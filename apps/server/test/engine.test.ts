import { describe, expect, it } from 'vitest';
import { describeChanges, normalize, score, validate, type Definition } from '../src/measure/engine.js';
import { exampleInstrument } from '../src/measure/format.js';

const copy = (): Definition => JSON.parse(JSON.stringify(exampleInstrument)) as Definition;

describe('Measure engine', () => {
  it('scores a sum, with reversed questions and bands', () => {
    // q1 is reversed (0..3): answering 0 scores 3.
    const result = score(copy(), { q1: 0, q2: 1, q3: 1, q4: 0 });
    expect(result.scores[0]).toMatchObject({ id: 'total', value: 5, band: 'Watch', level: 'watch', answered: 4, needed: 3 });
    expect(result.complete).toBe(true);
  });

  it('pro-rates when some answers are missing, and gives no score below the minimum', () => {
    expect(score(copy(), { q1: 3, q2: 3, q3: 3 }).scores[0]!.value).toBe(8); // (0+3+3) * 4/3
    expect(score(copy(), { q1: 3, q2: 3 }).scores[0]!.value).toBeNull();
  });

  it('raises alerts for flagged answers', () => {
    const result = score(copy(), { q4: 3 });
    expect(result.alerts).toEqual([expect.objectContaining({ itemId: 'q4', answer: 'Every day', message: 'Check safety with the client today', level: 'critical' })]);
  });

  it('ignores "not applicable" and unanswered questions', () => {
    const result = score(copy(), { q1: 'na', q2: '', q3: 2, q4: 1 });
    expect(result.answered).toBe(3);
    expect(result.scores[0]!.value).toBeNull();
  });

  it('handles totals made of other scores, and loops between scores', () => {
    const def = copy();
    def.scoring!.scores!.push({ id: 'double', label: 'Double', from: ['total', 'total'], method: 'sum' }, { id: 'a', label: 'A', from: ['b'] }, { id: 'b', label: 'B', from: ['a'] });
    const result = score(def, { q1: 3, q2: 1, q3: 1, q4: 1 });
    expect(result.scores.find((s) => s.id === 'double')!.value).toBe(6);
    expect(result.scores.find((s) => s.id === 'a')!.value).toBeNull();
  });

  it('finds problems that stop publishing', () => {
    const def = copy();
    def.name = '';
    def.sections![0]!.items![1]!.id = 'q1';
    def.scoring!.scores![0]!.items!.push('missing');
    def.scales!.often!.options[1]!.value = 0;
    const errors = validate(def).filter((p) => p.level === 'error').map((p) => p.message);
    expect(errors).toEqual(
      expect.arrayContaining([
        'Give the instrument a name.',
        'Two questions share the id "q1".',
        'Wellbeing concerns uses a question that no longer exists.',
        expect.stringMatching(/two answers with the same score/),
      ]),
    );
    expect(validate(copy()).filter((p) => p.level === 'error')).toEqual([]);
  });

  it('renames unsafe ids and keys, keeping references', () => {
    const def = copy();
    def.sections![0]!.items![0]!.id = '__proto__';
    def.scoring!.scores![0]!.items![0] = '__proto__';
    def.scales = { 'bad key!': def.scales!.often! };
    def.sections![0]!.scale = 'bad key!';
    const fixed = normalize(def);
    const newId = fixed.sections![0]!.items![0]!.id;
    expect(newId).not.toBe('__proto__');
    expect(fixed.scoring!.scores![0]!.items).toContain(newId);
    expect(Object.keys(fixed.scales!)).toEqual([fixed.sections![0]!.scale]);
  });

  it('describes what changed between versions', () => {
    const before = copy();
    const after = copy();
    after.sections![0]!.items![1]!.text = 'I slept badly';
    after.sections![0]!.items!.push({ id: 'q6', n: '6', text: 'I felt hopeful', type: 'scale', reverse: true });
    after.scoring!.scores![0]!.bands![0]!.upTo = 3;
    expect(describeChanges(before, after)).toEqual(['Added: 6. I felt hopeful', 'Changed: 2. I slept badly', 'Scoring changed']);
  });
});
