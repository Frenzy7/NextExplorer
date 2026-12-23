import { ref } from 'vue';

let instance = null;

/**
 * The question about a name already taken, shared by the upload engine that
 * asks it and the dialog that shows it.
 *
 * One question at a time. Closing the dialog any other way than by a button
 * cancels the upload: nobody chose what to do with the file, and sending
 * nothing is the answer that changes nothing.
 */
export function useUploadConflictPrompt() {
  if (instance) return instance;

  const question = ref(null);
  let resolvePending = null;

  const answer = (choice, all = false, rule = 'always') => {
    if (!resolvePending) return;
    const resolve = resolvePending;
    resolvePending = null;
    question.value = null;
    resolve({ choice, all, rule });
  };

  const cancel = () => answer('cancel');

  const ask = (next) => {
    cancel();
    question.value = next;
    return new Promise((resolve) => {
      resolvePending = resolve;
    });
  };

  instance = { question, ask, answer, cancel };
  return instance;
}
