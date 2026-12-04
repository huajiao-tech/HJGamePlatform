#!/usr/bin/env node
'use strict';

// Inspect the actual Creator output, not only TypeScript before optimization.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const ts = require(path.join(__dirname, '../game/node_modules/typescript'));

function visibilityExpression(text) {
    // Source inputs contain generic arrow members; exported JS is also valid TS.
    // JS parsing recovers after those members and loses the enclosing redraw method.
    // Reject malformed input before inspecting the recovered syntax tree.
    const file = ts.createSourceFile('game.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    assert.equal(file.parseDiagnostics.length, 0, 'Expected valid TypeScript/JavaScript');
    const assignments = [];
    function visit(node) {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            node.left.getText(file) === 'this.tableRoot.active') assignments.push(node);
        ts.forEachChild(node, visit);
    }
    visit(file);
    assert.equal(assignments.length, 1, 'Expected exactly one table visibility assignment');
    const assignment = assignments[0];
    assert(ts.isIdentifier(assignment.right), 'Visibility must reference a local condition');
    let method = assignment.parent;
    while (method && !ts.isMethodDeclaration(method)) method = method.parent;
    assert(method && method.name.getText(file) === 'redraw', 'Expected the game redraw method');
    const declarations = [];
    function find(node) {
        if (ts.isVariableDeclaration(node) && node.name.getText(file) === assignment.right.text) declarations.push(node);
        ts.forEachChild(node, find);
    }
    find(method);
    assert.equal(declarations.length, 1, 'Visibility initializer must be unambiguous');
    const expression = declarations[0].initializer;
    assert(expression, 'Missing visibility initializer');
    const temporaries = new Set();
    function identifiers(node) {
        if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
            !['Boolean', 'undefined', 'NaN', 'Infinity'].includes(node.text)) temporaries.add(node.text);
        ts.forEachChild(node, identifiers);
    }
    identifiers(expression);
    return {expression: expression.getText(file), temporaries: [...temporaries]};
}

const cases = [
    ['local', {unsupported: '', networkConfig: undefined}, true],
    ['online-no-network-object', {unsupported: '', networkConfig: {}}, false],
    ['online-no-room', {unsupported: '', networkConfig: {}, network: {}}, false],
    ['online-null-room', {unsupported: '', networkConfig: {}, displayedRoom: null, network: {room: null}}, false],
    ['online-network-room', {unsupported: '', networkConfig: {}, network: {room: {}}}, true],
    ['online-displayed-room', {unsupported: '', networkConfig: {}, displayedRoom: {}}, true],
    ['online-both-rooms', {unsupported: '', networkConfig: {}, displayedRoom: {}, network: {room: {}}}, true],
    ['unsupported-online', {unsupported: 'room', networkConfig: {}, displayedRoom: {}, network: {room: {}}}, false],
    ['unsupported-local', {unsupported: 'client'}, false],
];

function verify(text) {
    const {expression, temporaries} = visibilityExpression(text);
    const declaration = temporaries.length ? 'var ' + temporaries.join(',') + ';' : '';
    const condition = new Function(declaration + 'return (' + expression + ');');
    for (const [name, state, expected] of cases) {
        assert.equal(condition.call(state), expected, 'Incorrect table visibility: ' + name);
    }
    return {expression, casesPassed: cases.length};
}

module.exports = {visibilityExpression, verify};
if (require.main === module) {
    assert(process.argv.length > 2, 'Pass one or more actual Creator resource ZIPs');
    for (const file of process.argv.slice(2)) {
        const text = execFileSync('/usr/bin/unzip', ['-p', path.resolve(file), 'bundle/index.js'], {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024});
        const result = verify(text);
        console.log(JSON.stringify({archive: path.resolve(file), sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), ...result}));
    }
}
