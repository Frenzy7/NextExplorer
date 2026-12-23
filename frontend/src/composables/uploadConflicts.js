/**
 * What happens to an upload whose name is already taken, decided with the
 * person before anything is sent.
 *
 * Folders first — merging one is what makes the names inside it matter — then
 * the files, those on their own and those of merged folders together. Takes the
 * server's answer and the question as functions, so a test can state both.
 */

/** As many paths as the server looks at in one request. */
export const CONFLICT_CHECK_LIMIT = 500;

/** When "Replace" replaces. A file that does not match the rule is skipped. */
export const REPLACE_RULES = [
  'always',
  'newer',
  'differentSize',
  'differentSizeOrNewer',
  'bigger',
  'smaller',
];

const secondsOf = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : Math.floor(time / 1000);
};

/**
 * Whether the upload replaces what is there under a rule. Null when a size or
 * date the rule needs is not known: then the person decides, not a guess.
 *
 * Dates are compared in whole seconds, as not every disk keeps more than that.
 */
export const matchesReplaceRule = (rule, existing, incoming) => {
  const sizes = [existing?.size, incoming?.size];
  const sizeKnown = sizes.every((size) => Number.isFinite(size));
  const dates = [secondsOf(existing?.modified), secondsOf(incoming?.modified)];
  const newer = dates.includes(null) ? null : dates[1] > dates[0];
  const different = sizeKnown ? sizes[0] !== sizes[1] : null;

  switch (rule) {
    case 'newer':
      return newer;
    case 'differentSize':
      return different;
    case 'differentSizeOrNewer':
      if (different || newer) return true;
      return different === null || newer === null ? null : false;
    case 'bigger':
      return sizeKnown ? sizes[1] > sizes[0] : null;
    case 'smaller':
      return sizeKnown ? sizes[1] < sizes[0] : null;
    default:
      return true;
  }
};

const checkAll = async (check, uploadTo, paths) => {
  const byPath = new Map();
  for (let index = 0; index < paths.length; index += CONFLICT_CHECK_LIMIT) {
    const found = await check(uploadTo, paths.slice(index, index + CONFLICT_CHECK_LIMIT));
    found.forEach((conflict) => byPath.set(conflict.path, conflict));
  }
  return byPath;
};

/**
 * @param {object} options
 * @param {{ id: string, uploadTo: string, path: string, batch?: string, size?: number,
 *   modified?: number }[]} options.files  `path` is relative to `uploadTo`
 * @param {(uploadTo: string, paths: string[]) => Promise<object[]>} options.check
 * @param {(question: object) => Promise<{ choice: string, all?: boolean, rule?: string }>} options.ask
 * @returns {Promise<{ cancelled: boolean, skip: Set, replace: Set, merge: Set }>} ids of files
 */
export const resolveUploadConflicts = async ({ files, check, ask }) => {
  const outcome = { cancelled: false, skip: new Set(), replace: new Set(), merge: new Set() };

  const destinations = new Map();
  files.forEach((file) => {
    if (!destinations.has(file.uploadTo)) destinations.set(file.uploadTo, []);
    destinations.get(file.uploadTo).push(file);
  });

  const folderQuestions = [];
  const fileQuestions = [];

  for (const [uploadTo, group] of destinations) {
    const folders = new Map();
    const loose = [];
    group.forEach((file) => {
      const root = file.path.includes('/') ? file.path.split('/')[0] : '';
      if (!root) {
        loose.push(file);
        return;
      }
      const key = `${file.batch || ''}\u0000${root}`;
      if (!folders.has(key)) folders.set(key, { uploadTo, root, files: [] });
      folders.get(key).files.push(file);
    });

    const roots = [...folders.values()].map((folder) => folder.root);
    const names = [...new Set([...roots, ...loose.map((file) => file.path)])];
    const taken = await checkAll(check, uploadTo, names);

    folders.forEach((folder) => {
      if (taken.get(folder.root)?.kind === 'folder') folderQuestions.push(folder);
    });
    loose.forEach((file) => {
      const existing = taken.get(file.path);
      if (existing?.kind === 'file') fileQuestions.push({ file, existing });
    });
  }

  let folderChoice = null;
  for (const [index, folder] of folderQuestions.entries()) {
    let choice = folderChoice;
    if (!choice) {
      const answer = await ask({
        kind: 'folder',
        name: folder.root,
        remaining: folderQuestions.length - index - 1,
      });
      choice = answer.choice;
      if (answer.all) folderChoice = choice;
    }
    if (choice === 'cancel') return { ...outcome, cancelled: true };
    if (choice !== 'merge') continue;

    folder.files.forEach((file) => outcome.merge.add(file.id));
    const taken = await checkAll(
      check,
      folder.uploadTo,
      folder.files.map((file) => file.path)
    );
    folder.files.forEach((file) => {
      const existing = taken.get(file.path);
      if (existing?.kind === 'file') fileQuestions.push({ file, existing });
    });
  }

  let fileChoice = null;
  let fileRule = 'always';
  for (const [index, { file, existing }] of fileQuestions.entries()) {
    const canReplace = existing.canReplace !== false;
    // "Replace all" was not said about a file that cannot be replaced: that one
    // is asked about on its own.
    let choice = fileChoice === 'replace' && !canReplace ? null : fileChoice;
    let matches = choice === 'replace' ? matchesReplaceRule(fileRule, existing, file) : true;
    let canCompare = matches !== null;
    while (!choice || matches === null) {
      const answer = await ask({
        kind: 'file',
        name: file.path,
        existing: { size: existing.size, modified: existing.modified },
        incoming: { size: file.size, modified: file.modified },
        canReplace,
        canCompare,
        remaining: fileQuestions.length - index - 1,
      });
      choice = answer.choice;
      const rule = (canCompare && answer.rule) || 'always';
      if (answer.all) {
        fileChoice = choice;
        fileRule = rule;
      }
      matches = choice === 'replace' ? matchesReplaceRule(rule, existing, file) : true;
      // The rule cannot be applied to this file: ask about it without one.
      if (matches === null) canCompare = false;
    }
    if (choice === 'cancel') return { ...outcome, cancelled: true };
    if (choice === 'skip') outcome.skip.add(file.id);
    if (choice === 'replace' && canReplace) {
      (matches ? outcome.replace : outcome.skip).add(file.id);
    }
  }

  return outcome;
};
