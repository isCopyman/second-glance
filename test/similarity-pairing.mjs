import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { calculateSetSimilarity, pairLinesBySimilarity } = require('../out/diffSimilarity.js');

function runCase(name, fn) {
    try {
        fn();
        console.log(`PASS ${name}`);
    } catch (error) {
        console.error(`FAIL ${name}`);
        console.error(error);
        process.exitCode = 1;
    }
}

runCase('anagram-like reordered chars should not look highly similar', () => {
    const score = calculateSetSimilarity('abc', 'cba');
    assert.ok(score < 0.3, `expected < 0.3, got ${score}`);
});

runCase('same words with whitespace/comment prefix should stay highly similar', () => {
    const score = calculateSetSimilarity('// TODO fix parser', 'TODO   fix parser');
    assert.ok(score >= 0.85, `expected >= 0.85, got ${score}`);
});

runCase('shared keywords with small additions should stay similar', () => {
    const score = calculateSetSimilarity('const retryCount = 3', 'const retryCount = 5 // hotfix');
    assert.ok(score >= 0.55, `expected >= 0.55, got ${score}`);
});

runCase('different semantics should remain low similarity', () => {
    const score = calculateSetSimilarity('renderUserCard(profile)', 'deleteCacheEntry(key)');
    assert.ok(score < 0.3, `expected < 0.3, got ${score}`);
});

runCase('symbol-dominant lines should be stable and not throw', () => {
    const score = calculateSetSimilarity('------', '====');
    assert.equal(Number.isFinite(score), true);
    assert.equal(score, 0);
});

function pair(before, after) {
    return pairLinesBySimilarity(before.map(text => ({ text, normalized: text })), after, after);
}

runCase('a leading comment cannot steal the paragraph it describes', () => {
    const pairing = pair(['The harbour office stores the tide charts.'], [
        '% Check the tide charts.', 'The harbour office stores the tide records.'
    ]);
    assert.deepEqual([...pairing.pairedByAdded], [[1, 0]]);
    assert.deepEqual(pairing.unpairedAdded, [0]);
});

runCase('removing a label leaves the revised paragraph paired', () => {
    const pairing = pair(['\\label{pier}', 'A blue boat crossed the bay.'], ['A red boat crossed the bay.']);
    assert.deepEqual([...pairing.pairedByAdded], [[0, 1]]);
    assert.deepEqual(pairing.unpairedDeleted, [0]);
});

runCase('unrelated remaining lines are paired in order', () => {
    const pairing = pair(['one', 'two', 'the last line'], ['a', 'b', 'c', 'the final line']);
    assert.deepEqual([...pairing.pairedByAdded], [[0, 0], [1, 1], [3, 2]]);
});

runCase('production pairing keeps positional edits together and leaves unrelated additions separate', () => {
    const pairing = pairLinesBySimilarity(
        [{ text: 'const count = 1', normalized: 'const count = 1' }],
        ['const count = 2', 'deleteCacheEntry(key)'],
        ['const count = 2', 'deleteCacheEntry(key)']
    );

    assert.deepEqual([...pairing.pairedByAdded.entries()], [[0, 0]]);
    assert.deepEqual(pairing.unpairedDeleted, []);
    assert.deepEqual(pairing.unpairedAdded, [1]);
});
