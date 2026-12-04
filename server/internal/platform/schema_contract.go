package platform

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// Derive expected semantics from our reviewed, embedded migration. Do not trust
// a copied version row: binary keys, unique indexes and InnoDB are invariants.
type schemaQuery interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}
type columnContract struct {
	kind         string
	nullable     bool
	defaultValue sql.NullString
	extra        string
	charset      string
}
type indexContract struct {
	columns string
	unique  bool
}
type tableContract struct {
	columns map[string]columnContract
	indexes map[string]indexContract
}

var tableDDL = regexp.MustCompile(`(?s)CREATE TABLE IF NOT EXISTS (gp_[a-z_]+) \((.*?)\) ENGINE=InnoDB`)
var columnDDL = regexp.MustCompile(`^([a-z_][a-z0-9_]*) (VARBINARY\([0-9]+\)|VARCHAR\([0-9]+\)|CHAR\([0-9]+\)|BIGINT UNSIGNED|BIGINT|INT|BOOLEAN|LONGBLOB|BLOB) (.*)$`)
var indexDDL = regexp.MustCompile(`^(UNIQUE KEY|KEY) ([a-z_]+)\(([^)]+)\)$`)

func expectedSchema() (map[string]tableContract, error) {
	return expectedSchemaSource(controlSchema, 7)
}
func expectedSchemaSource(source string, count int) (map[string]tableContract, error) {
	result := map[string]tableContract{}
	for _, match := range tableDDL.FindAllStringSubmatch(source, -1) {
		table := tableContract{map[string]columnContract{}, map[string]indexContract{}}
		for _, line := range strings.Split(match[2], "\n") {
			line = strings.TrimSuffix(strings.TrimSpace(line), ",")
			if line == "" {
				continue
			}
			if strings.HasPrefix(line, "PRIMARY KEY(") {
				table.indexes["PRIMARY"] = indexContract{strings.TrimSuffix(strings.TrimPrefix(line, "PRIMARY KEY("), ")"), true}
				continue
			}
			if index := indexDDL.FindStringSubmatch(line); index != nil {
				table.indexes[index[2]] = indexContract{index[3], index[1] == "UNIQUE KEY"}
				continue
			}
			c := columnDDL.FindStringSubmatch(line)
			if c == nil {
				return nil, errors.New("unsupported embedded migration declaration")
			}
			kind := strings.ToLower(c[2])
			if kind == "boolean" {
				kind = "tinyint(1)"
			}
			column := columnContract{kind: kind, nullable: !strings.Contains(c[3], "NOT NULL")}
			if m := regexp.MustCompile(`DEFAULT ('[^']*'|[0-9]+)`).FindStringSubmatch(c[3]); m != nil {
				column.defaultValue = sql.NullString{String: strings.Trim(m[1], "'"), Valid: true}
			}
			if strings.Contains(c[3], "AUTO_INCREMENT") {
				column.extra = "auto_increment"
			}
			if strings.Contains(c[3], "CHARACTER SET ascii") {
				column.charset = "ascii"
			} else if strings.HasPrefix(kind, "varchar(") {
				column.charset = "*"
			}
			table.columns[c[1]] = column
			if strings.Contains(c[3], "PRIMARY KEY") {
				table.indexes["PRIMARY"] = indexContract{c[1], true}
			}
		}
		result[match[1]] = table
	}
	if len(result) != count {
		return nil, errors.New("unexpected platform schema table set")
	}
	return result, nil
}
func validateSchema(ctx context.Context, db schemaQuery) error {
	expected, e := expectedSchema()
	if e != nil {
		return e
	}
	return validateTables(ctx, db, expected)
}
func validateTables(ctx context.Context, db schemaQuery, expected map[string]tableContract) error {
	engines, e := db.QueryContext(ctx, "SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME LIKE 'gp\\_%'")
	if e != nil {
		return e
	}
	found := map[string]bool{}
	for engines.Next() {
		var name, engine string
		if e = engines.Scan(&name, &engine); e != nil {
			engines.Close()
			return e
		}
		if _, ok := expected[name]; ok {
			if engine != "InnoDB" {
				engines.Close()
				return fmt.Errorf("platform schema: %s must use InnoDB", name)
			}
			found[name] = true
		}
	}
	e = engines.Err()
	engines.Close()
	if e != nil {
		return e
	}
	for table, contract := range expected {
		if !found[table] {
			return fmt.Errorf("platform schema: table %s missing", table)
		}
		rows, e := db.QueryContext(ctx, "SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?", table)
		if e != nil {
			return e
		}
		columns := map[string]columnContract{}
		for rows.Next() {
			var name, kind, nullable string
			var def, charset sql.NullString
			var extra string
			if e = rows.Scan(&name, &kind, &nullable, &def, &extra, &charset); e != nil {
				rows.Close()
				return e
			}
			if contract.columns[name].charset == "*" {
				charset.String = "*"
			}
			columns[name] = columnContract{strings.ToLower(kind), nullable == "YES", def, extra, charset.String}
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return e
		}
		if len(columns) != len(contract.columns) {
			return fmt.Errorf("platform schema: %s column set mismatch", table)
		}
		for name, want := range contract.columns {
			if columns[name] != want {
				return fmt.Errorf("platform schema: %s.%s type/nullability mismatch", table, name)
			}
		}
		rows, e = db.QueryContext(ctx, "SELECT INDEX_NAME,NON_UNIQUE,GROUP_CONCAT(CONCAT(COLUMN_NAME,IF(SUB_PART IS NULL,'',CONCAT('(',SUB_PART,')'))) ORDER BY SEQ_IN_INDEX SEPARATOR ',') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? GROUP BY INDEX_NAME,NON_UNIQUE", table)
		if e != nil {
			return e
		}
		indexes := map[string]indexContract{}
		for rows.Next() {
			var name, columns string
			var nonUnique int
			if e = rows.Scan(&name, &nonUnique, &columns); e != nil {
				rows.Close()
				return e
			}
			indexes[name] = indexContract{columns, nonUnique == 0}
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return e
		}
		for name, want := range contract.indexes {
			if indexes[name] != want {
				return fmt.Errorf("platform schema: %s index %s mismatch", table, name)
			}
		}
	}
	return nil
}
