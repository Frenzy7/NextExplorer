import { describe, expect, it, vi } from 'vitest';

import {
  CONFLICT_CHECK_LIMIT,
  REPLACE_RULES,
  matchesReplaceRule,
  resolveUploadConflicts,
} from './uploadConflicts';

/**
 * Which questions are asked, and what an answer covers. "Do the same for all"
 * is the part that can hurt: it must cover what the person was looking at and
 * nothing else.
 */

const file = (path, extra = {}) => ({ id: path, uploadTo: 'Docs', path, batch: 'b1', ...extra });

/** Answers in order, and the questions they were given to. */
const answering = (...answers) => {
  const questions = [];
  const ask = vi.fn(async (question) => {
    questions.push(question);
    return answers.shift();
  });
  return { ask, questions };
};

const holding = (entries) => async (_to, paths) =>
  paths.filter((path) => entries[path]).map((path) => ({ path, ...entries[path] }));

const FILE = { kind: 'file', canReplace: true };
const LOCKED = { kind: 'file', canReplace: false };
const FOLDER = { kind: 'folder' };

describe('settling names already taken', () => {
  it('asks nothing when nothing is taken', async () => {
    const { ask } = answering();
    const outcome = await resolveUploadConflicts({ files: [file('a')], check: holding({}), ask });

    expect(ask).not.toHaveBeenCalled();
    expect(outcome.replace.size + outcome.skip.size + outcome.merge.size).toBe(0);
  });

  it('asks file by file, and says how many are left', async () => {
    const { ask, questions } = answering({ choice: 'replace' }, { choice: 'skip' });
    const outcome = await resolveUploadConflicts({
      files: [file('a'), file('b'), file('c')],
      check: holding({ a: FILE, c: FILE }),
      ask,
    });

    expect(questions.map(({ name, remaining }) => [name, remaining])).toEqual([
      ['a', 1],
      ['c', 0],
    ]);
    expect([...outcome.replace]).toEqual(['a']);
    expect([...outcome.skip]).toEqual(['c']);
  });

  it('stops asking once told to do the same for all', async () => {
    const { ask } = answering({ choice: 'replace', all: true });
    const outcome = await resolveUploadConflicts({
      files: [file('a'), file('b'), file('c')],
      check: holding({ a: FILE, b: FILE, c: FILE }),
      ask,
    });

    expect(ask).toHaveBeenCalledTimes(1);
    expect(outcome.replace.size).toBe(3);
  });

  it('still asks about a file that cannot be replaced after "replace all"', async () => {
    const { ask, questions } = answering({ choice: 'replace', all: true }, { choice: 'skip' });
    const outcome = await resolveUploadConflicts({
      files: [file('a'), file('b'), file('c')],
      check: holding({ a: FILE, b: LOCKED, c: FILE }),
      ask,
    });

    expect(questions.map((question) => question.name)).toEqual(['a', 'b']);
    expect([...outcome.replace]).toEqual(['a', 'c']);
    expect([...outcome.skip]).toEqual(['b']);
  });

  it('does not carry an answer about folders over to files', async () => {
    const { ask, questions } = answering(
      { choice: 'merge', all: true },
      { choice: 'keepBoth', all: true }
    );
    const outcome = await resolveUploadConflicts({
      files: [file('One/a'), file('Two/a'), file('Two/b')],
      check: holding({ One: FOLDER, Two: FOLDER, 'One/a': FILE, 'Two/a': FILE }),
      ask,
    });

    expect(questions.map((question) => question.kind)).toEqual(['folder', 'file']);
    expect(outcome.merge.size).toBe(3);
    expect(outcome.replace.size).toBe(0);
  });

  it('does not ask about files of a folder that is not merged', async () => {
    const { ask } = answering({ choice: 'keepBoth' });
    const outcome = await resolveUploadConflicts({
      files: [file('One/a')],
      check: holding({ One: FOLDER, 'One/a': FILE }),
      ask,
    });

    expect(ask).toHaveBeenCalledTimes(1);
    expect(outcome.merge.size).toBe(0);
  });

  it('leaves a name held by the other kind to the server, which never replaces it', async () => {
    const { ask } = answering();
    await resolveUploadConflicts({
      files: [file('a'), file('Trip/b')],
      check: holding({ a: FOLDER, Trip: FILE }),
      ask,
    });

    expect(ask).not.toHaveBeenCalled();
  });

  it('cancels the lot from any question', async () => {
    const { ask } = answering({ choice: 'replace' }, { choice: 'cancel' });
    const outcome = await resolveUploadConflicts({
      files: [file('a'), file('b')],
      check: holding({ a: FILE, b: FILE }),
      ask,
    });

    expect(outcome.cancelled).toBe(true);
  });

  it('asks the server in portions it accepts', async () => {
    const check = vi.fn(async () => []);
    const files = Array.from({ length: CONFLICT_CHECK_LIMIT + 1 }, (_, index) => file(`f${index}`));
    await resolveUploadConflicts({ files, check, ask: vi.fn() });

    expect(check.mock.calls.map(([, paths]) => paths.length)).toEqual([CONFLICT_CHECK_LIMIT, 1]);
  });
});

describe('replacing under a rule', () => {
  const OLD = '2026-01-01T10:00:00.000Z';
  const at = (iso) => new Date(iso).getTime();
  const there = { size: 100, modified: OLD };

  it.each([
    ['same size, same date', { size: 100, modified: at(OLD) }, []],
    [
      'same size, newer',
      { size: 100, modified: at(OLD) + 5000 },
      ['newer', 'differentSizeOrNewer'],
    ],
    ['same size, older', { size: 100, modified: at(OLD) - 5000 }, []],
    [
      'bigger and older',
      { size: 101, modified: at(OLD) - 5000 },
      ['differentSize', 'differentSizeOrNewer', 'bigger'],
    ],
    [
      'smaller and newer',
      { size: 99, modified: at(OLD) + 5000 },
      ['newer', 'differentSize', 'differentSizeOrNewer', 'smaller'],
    ],
    ['empty', { size: 0, modified: at(OLD) }, ['differentSize', 'differentSizeOrNewer', 'smaller']],
    ['newer by less than a second', { size: 100, modified: at(OLD) + 900 }, []],
  ])('%s', (_name, incoming, expected) => {
    const matching = REPLACE_RULES.filter((rule) => matchesReplaceRule(rule, there, incoming));
    expect(matching).toEqual(['always', ...expected]);
  });

  it('does not guess when a size or date is missing', () => {
    const noDate = { size: 100 };
    const noSize = { modified: at(OLD) };
    expect(matchesReplaceRule('newer', there, noDate)).toBeNull();
    expect(matchesReplaceRule('newer', there, { size: 1, modified: 'x' })).toBeNull();
    expect(matchesReplaceRule('bigger', there, noSize)).toBeNull();
    expect(matchesReplaceRule('smaller', there, noSize)).toBeNull();
    expect(matchesReplaceRule('differentSize', there, noSize)).toBeNull();
    expect(matchesReplaceRule('differentSizeOrNewer', there, noDate)).toBeNull();
    expect(matchesReplaceRule('differentSizeOrNewer', there, { size: 7 })).toBe(true);
  });

  const taken = { a: { ...FILE, ...there }, b: { ...FILE, ...there }, c: { ...FILE, ...there } };

  it('replaces what matches and skips the rest, after one answer', async () => {
    const { ask } = answering({ choice: 'replace', all: true, rule: 'bigger' });
    const outcome = await resolveUploadConflicts({
      files: [file('a', { size: 50 }), file('b', { size: 150 }), file('c', { size: 100 })],
      check: holding(taken),
      ask,
    });

    expect(ask).toHaveBeenCalledTimes(1);
    expect([...outcome.replace]).toEqual(['b']);
    expect([...outcome.skip]).toEqual(['a', 'c']);
  });

  it('asks about a file the rule cannot judge, without offering a rule', async () => {
    const { ask, questions } = answering(
      { choice: 'replace', all: true, rule: 'newer' },
      { choice: 'replace', rule: 'newer' }
    );
    const newer = { size: 100, modified: at(OLD) + 5000 };
    const outcome = await resolveUploadConflicts({
      files: [file('a', newer), file('b', { size: 100 }), file('c', newer)],
      check: holding(taken),
      ask,
    });

    expect(questions.map(({ name, canCompare }) => [name, canCompare])).toEqual([
      ['a', true],
      ['b', false],
    ]);
    expect([...outcome.replace]).toEqual(['a', 'b', 'c']);
    expect(outcome.skip.size).toBe(0);
  });

  it('keeps a rule to the file it was given for unless told otherwise', async () => {
    const { ask } = answering(
      { choice: 'replace', all: false, rule: 'smaller' },
      { choice: 'replace', all: false, rule: 'always' }
    );
    const outcome = await resolveUploadConflicts({
      files: [file('a', { size: 150 }), file('b', { size: 150 })],
      check: holding(taken),
      ask,
    });

    expect([...outcome.skip]).toEqual(['a']);
    expect([...outcome.replace]).toEqual(['b']);
  });
});
