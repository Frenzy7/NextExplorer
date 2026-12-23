import { afterEach, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';

import UploadConflictDialog from '@/components/UploadConflictDialog.vue';
import { useUploadConflictPrompt } from '@/composables/useUploadConflictPrompt';
import en from '@/i18n/locales/en.json';

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } });
const prompt = useUploadConflictPrompt();

let wrapper = null;

afterEach(() => {
  prompt.cancel();
  wrapper?.unmount();
  wrapper = null;
});

const show = async (question) => {
  wrapper = mount(UploadConflictDialog, { global: { plugins: [i18n] }, attachTo: document.body });
  const answer = prompt.ask(question);
  await flushPromises();
  return answer;
};
const button = (name) => document.querySelector(`[data-test="${name}"]`);
const aFile = (extra = {}) => ({
  kind: 'file',
  name: 'note.txt',
  existing: { size: 1024, modified: '2026-01-01T00:00:00.000Z' },
  incoming: { size: 2048, modified: 1767312000000 },
  canReplace: true,
  remaining: 0,
  ...extra,
});

/** Wrapped, so awaiting `show` does not wait for the answer itself. */
const asking = async (question) => {
  const pending = show(question).then((answer) => answer);
  await flushPromises();
  return { pending };
};

describe('the question about a name already taken', () => {
  it('shows both files and answers with the button pressed', async () => {
    const { pending } = await asking(aFile());

    const text = document.querySelector('[role="dialog"]').textContent;
    expect(text).toContain('note.txt');
    expect(text).toContain('1 KB');
    expect(text).toContain('2 KB');
    expect(button('apply-to-all')).toBeNull();
    button('replace').click();

    expect(await pending).toEqual({ choice: 'replace', all: false, rule: 'always' });
    await flushPromises();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('carries "do the same for all", and forgets it for the next question', async () => {
    const { pending } = await asking(aFile({ remaining: 4 }));
    button('apply-to-all').click();
    await flushPromises();
    button('skip').click();
    expect(await pending).toEqual({ choice: 'skip', all: true, rule: 'always' });

    const next = prompt.ask(aFile({ remaining: 3 }));
    await flushPromises();
    expect(button('apply-to-all').checked).toBe(false);
    button('keep-both').click();
    expect(await next).toEqual({ choice: 'keepBoth', all: false, rule: 'always' });
  });

  it('offers a rule for the remaining files, ticks "all", and forgets both', async () => {
    const { pending } = await asking(aFile({ remaining: 2 }));
    const menu = button('replace-rule');
    expect(menu.options).toHaveLength(6);
    expect(menu.value).toBe('always');
    menu.value = 'bigger';
    menu.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(button('apply-to-all').checked).toBe(true);
    button('replace').click();
    expect(await pending).toEqual({ choice: 'replace', all: true, rule: 'bigger' });

    prompt.ask(aFile({ remaining: 1 }));
    await flushPromises();
    expect(button('replace-rule').value).toBe('always');
    expect(button('apply-to-all').checked).toBe(false);
  });

  it.each([
    ['one file', { remaining: 0 }],
    ['a file that cannot be replaced', { remaining: 2, canReplace: false }],
    ['a file that cannot be compared', { remaining: 2, canCompare: false }],
  ])('offers no rule for %s', async (_name, extra) => {
    await asking(aFile(extra));

    expect(button('replace-rule')).toBeNull();
  });

  it('does not offer to replace what cannot be', async () => {
    await asking(aFile({ canReplace: false }));

    expect(button('replace')).toBeNull();
    expect(button('skip')).not.toBeNull();
  });

  it('offers to merge a folder, not to replace or skip it', async () => {
    const { pending } = await asking({ kind: 'folder', name: 'Trip', remaining: 0 });

    expect(button('replace')).toBeNull();
    expect(button('skip')).toBeNull();
    button('merge').click();
    expect((await pending).choice).toBe('merge');
  });

  it('cancels when closed with Escape', async () => {
    const { pending } = await asking(aFile());
    document
      .querySelector('[role="dialog"]')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect((await pending).choice).toBe('cancel');
  });
});
