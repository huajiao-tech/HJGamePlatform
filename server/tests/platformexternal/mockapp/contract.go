package main

// This schema is deliberately independent of the platform's Go DTOs.
import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"unicode/utf8"
)

var invalidBody = errors.New("invalid contract body")

func object(raw []byte, required, optional []string) (map[string]json.RawMessage, error) {
	if !utf8.Valid(raw) {
		return nil, invalidBody
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	if token, e := d.Token(); e != nil || token != json.Delim('{') {
		return nil, invalidBody
	}
	out := map[string]json.RawMessage{}
	allowed := map[string]bool{}
	for _, key := range append(append([]string{}, required...), optional...) {
		allowed[key] = true
	}
	for d.More() {
		token, e := d.Token()
		if e != nil {
			return nil, invalidBody
		}
		key, ok := token.(string)
		if !ok || !allowed[key] || out[key] != nil {
			return nil, invalidBody
		}
		var value json.RawMessage
		if d.Decode(&value) != nil || bytes.Equal(value, []byte("null")) {
			return nil, invalidBody
		}
		out[key] = value
	}
	if token, e := d.Token(); e != nil || token != json.Delim('}') {
		return nil, invalidBody
	}
	if _, e := d.Token(); e != io.EOF {
		return nil, invalidBody
	}
	for _, key := range required {
		if out[key] == nil {
			return nil, invalidBody
		}
	}
	return out, nil
}
func textField(m map[string]json.RawMessage, key string, max int, empty bool) bool {
	var v string
	return json.Unmarshal(m[key], &v) == nil && utf8.ValidString(v) && len(v) <= max && (empty || v != "")
}
func intField(m map[string]json.RawMessage, key string, min int64) (int64, bool) {
	v, e := strconv.ParseInt(string(m[key]), 10, 64)
	return v, e == nil && v >= min
}
func stringValue(m map[string]json.RawMessage, key string) string {
	var v string
	_ = json.Unmarshal(m[key], &v)
	return v
}
func validateCallback(path string, raw []byte) (map[string]json.RawMessage, error) {
	fields := map[string][]string{
		"/callbacks/get_sstoken": {"code"}, "/callbacks/update_sstoken": {"ss_token"}, "/callbacks/get_user_info": {"ss_token"},
		"/callbacks/authorize_room":   {"uid", "ss_token", "mg_id", "room_id", "action"},
		"/callbacks/report_game_info": {"event_id", "report_type", "report_msg"}, "/callbacks/notify": {"app_id", "notify_id", "notify_time", "notify_event", "data"},
	}
	keys, ok := fields[path]
	if !ok {
		return nil, invalidBody
	}
	q, e := object(raw, keys, nil)
	if e != nil {
		return nil, e
	}
	switch path {
	case "/callbacks/report_game_info":
		if !textField(q, "event_id", 128, false) {
			return nil, invalidBody
		}
		kind := stringValue(q, "report_type")
		required := []string{"mg_id", "mg_id_str", "room_id", "game_round_id", "game_mode", "battle_start_at"}
		if kind == "game_start" {
			required = append(required, "players")
		} else if kind == "game_settle" {
			required = append(required, "battle_end_at", "battle_duration", "results")
		} else {
			return nil, invalidBody
		}
		msg, e := object(q["report_msg"], required, []string{"status", "cancel_reason"})
		if e != nil {
			return nil, e
		}
		mg, ok := intField(msg, "mg_id", 1)
		if !ok || strconv.FormatInt(mg, 10) != stringValue(msg, "mg_id_str") {
			return nil, invalidBody
		}
		if !textField(msg, "room_id", 128, false) || !textField(msg, "game_round_id", 128, false) {
			return nil, invalidBody
		}
		if _, ok = intField(msg, "game_mode", 1); !ok {
			return nil, invalidBody
		}
		start, ok := intField(msg, "battle_start_at", 1)
		if !ok || start > 9999999999 {
			return nil, invalidBody
		}
		field := "players"
		itemKeys := []string{"uid", "is_ai"}
		if kind == "game_settle" {
			field = "results"
			itemKeys = []string{"uid", "rank", "is_ai", "is_escaped", "is_win"}
			end, ok := intField(msg, "battle_end_at", start)
			if !ok {
				return nil, invalidBody
			}
			duration, ok := intField(msg, "battle_duration", 0)
			if !ok || duration != end-start {
				return nil, invalidBody
			}
		}
		var entries []json.RawMessage
		if json.Unmarshal(msg[field], &entries) != nil {
			return nil, invalidBody
		}
		if kind == "game_start" && len(entries) != 2 {
			return nil, invalidBody
		}
		if kind == "game_settle" && len(entries) != 2 && !(len(entries) == 0 && stringValue(msg, "status") == "cancelled" && textField(msg, "cancel_reason", 128, false)) {
			return nil, invalidBody
		}
		for _, entry := range entries {
			v, e := object(entry, itemKeys, nil)
			if e != nil || !textField(v, "uid", 200, false) {
				return nil, invalidBody
			}
			ai, ok := intField(v, "is_ai", 0)
			if !ok || ai != 0 {
				return nil, invalidBody
			}
			if kind == "game_settle" {
				rank, ok := intField(v, "rank", 1)
				if !ok || rank > 2 {
					return nil, invalidBody
				}
				escaped, ok := intField(v, "is_escaped", 0)
				if !ok || escaped > 1 {
					return nil, invalidBody
				}
				win, ok := intField(v, "is_win", 1)
				if !ok || win > 2 {
					return nil, invalidBody
				}
			}
		}
	case "/callbacks/notify":
		for _, key := range []string{"app_id", "notify_id", "notify_time", "notify_event"} {
			if !textField(q, key, 128, false) {
				return nil, invalidBody
			}
		}
		if _, e := strconv.ParseInt(stringValue(q, "notify_time"), 10, 64); e != nil {
			return nil, invalidBody
		}
		if stringValue(q, "notify_event") != "gp.room.state.changed" {
			return nil, invalidBody
		}
		keys := []string{"room_id", "mg_id", "game_round_id", "phase", "revision", "closed"}
		data, e := object(q["data"], keys, nil)
		if e != nil {
			return nil, e
		}
		if !textField(data, "room_id", 128, false) || !textField(data, "mg_id", 20, false) {
			return nil, invalidBody
		}
		if _, e := strconv.ParseInt(stringValue(data, "mg_id"), 10, 64); e != nil {
			return nil, invalidBody
		}
		if _, ok := intField(data, "revision", 1); !ok {
			return nil, invalidBody
		}
		var closed bool
		if json.Unmarshal(data["closed"], &closed) != nil || !textField(data, "phase", 32, false) || !textField(data, "game_round_id", 128, false) {
			return nil, invalidBody
		}
	default:
		for _, key := range keys {
			if !textField(q, key, 8192, false) {
				return nil, invalidBody
			}
		}
	}
	return q, nil
}
