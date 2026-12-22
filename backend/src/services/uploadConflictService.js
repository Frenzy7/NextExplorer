/**
 * What an upload does about a name that is already taken.
 *
 * Two halves. Before anything is sent, the client asks which of its names are
 * held, so the person can be asked what to do with each. Afterwards the upload
 * says what they chose: with `onConflict=replace` the file there is replaced,
 * its content kept as an earlier version like any other save; with anything
 * else — nothing at all included — the upload moves on to "name (1).ext" and
 * never replaces what it finds.
 *
 * Replacing needs the right to write the file itself, not only the right to
 * upload beside it: a folder may accept uploads and hold a read-only file.
 */
const fs = require('fs/promises');
const path = require('path');

const { ForbiddenError, ValidationError } = require('../errors/AppError');
const { normalizeRelativePath } = require('../utils/pathUtils');
const { placeWithoutOverwrite } = require('../utils/placeWithoutOverwrite');
const { ACTIONS, authorizeAndResolve } = require('./authorizationService');
const versions = require('./versions/operations');

const REPLACE = 'replace';
const MAX_PATHS = 500;
const LOOKUPS_AT_ONCE = 16;

const wantsReplace = (value) => value === REPLACE;

const lstatOrNull = async (absolutePath) => {
  try {
    return await fs.lstat(absolutePath);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
};

/** Refuse a replacement the person has no right to make, when there is something to replace. */
const assertReplaceAllowed = async ({ target, logicalPath, context }) => {
  const stats = await lstatOrNull(target);
  if (!stats?.isFile()) return null;
  const { allowed, accessInfo } = await authorizeAndResolve(context, logicalPath, ACTIONS.write);
  if (!allowed) {
    throw new ForbiddenError(accessInfo?.denialReason || 'This file cannot be replaced.');
  }
  return stats;
};

/**
 * Put a received file under its name, the way the person asked for.
 *
 * Only an ordinary file is ever replaced. A folder or a link holding the name
 * is left alone and the upload takes the next free one.
 *
 * @returns {Promise<{ name: string, path: string, replacedSize: number|null }>}
 */
const placeUpload = async ({
  temporaryPath,
  directory,
  desiredName,
  onConflict,
  logicalPath,
  context,
}) => {
  const target = path.join(directory, desiredName);
  const replaced = wantsReplace(onConflict)
    ? await assertReplaceAllowed({ target, logicalPath, context })
    : null;

  if (!replaced) {
    const placed = await placeWithoutOverwrite(temporaryPath, directory, desiredName);
    return { ...placed, replacedSize: null };
  }

  await versions.replaceWithTemporary(target, temporaryPath, {
    author: versions.authorOf(context),
    source: 'upload',
    explicit: true,
  });
  return { name: desiredName, path: target, replacedSize: replaced.size };
};

/**
 * Which of these paths, relative to the upload's destination, are taken.
 *
 * What the person may not see is left out rather than reported: the answer
 * must not become a way to find out what a hidden folder holds. The upload
 * itself still never replaces it.
 */
const findUploadConflicts = async ({ uploadTo, paths, context }) => {
  if (!Array.isArray(paths) || paths.some((entry) => typeof entry !== 'string')) {
    throw new ValidationError('A list of paths is required.');
  }
  if (paths.length > MAX_PATHS) {
    throw new ValidationError(`At most ${MAX_PATHS} paths can be checked at once.`);
  }

  const { allowed, accessInfo, resolved } = await authorizeAndResolve(
    context,
    normalizeRelativePath(uploadTo || ''),
    ACTIONS.upload
  );
  if (!allowed || !resolved) {
    throw new ForbiddenError(accessInfo?.denialReason || 'Cannot upload files to this path.');
  }

  const lookUp = async (requested) => {
    const relative = normalizeRelativePath(requested);
    if (!relative) return null;
    const stats = await lstatOrNull(path.join(resolved.absolutePath, relative));
    if (!stats || (!stats.isFile() && !stats.isDirectory())) return null;

    const logicalPath = normalizeRelativePath(path.posix.join(resolved.relativePath, relative));
    const { allowed: visible } = await authorizeAndResolve(context, logicalPath, ACTIONS.read);
    if (!visible) return null;
    if (stats.isDirectory()) return { path: requested, kind: 'folder' };

    const { allowed: canReplace } = await authorizeAndResolve(context, logicalPath, ACTIONS.write);
    return {
      path: requested,
      kind: 'file',
      size: stats.size,
      modified: stats.mtime.toISOString(),
      canReplace,
    };
  };

  const conflicts = [];
  for (let index = 0; index < paths.length; index += LOOKUPS_AT_ONCE) {
    const found = await Promise.all(paths.slice(index, index + LOOKUPS_AT_ONCE).map(lookUp));
    conflicts.push(...found.filter(Boolean));
  }
  return conflicts;
};

module.exports = { wantsReplace, assertReplaceAllowed, placeUpload, findUploadConflicts };
