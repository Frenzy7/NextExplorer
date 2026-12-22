import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import express from 'express';
import request from 'supertest';
import { setupTestEnv } from '../helpers/env-test-utils.js';

/**
 * Replacing a file by uploading over it, which happens only when the person was
 * asked and said so. What it must get right is what it could lose: the content
 * replaced is kept as a version, a file the person may only read stays as it
 * is, and an upload that says nothing still never replaces anything.
 */

const ADMIN = { id: 'admin-1', roles: ['admin'] };

let envContext;
let server;

afterEach(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
  if (envContext) await envContext.cleanup();
  envContext = null;
});

const seed = async (env = {}) => {
  envContext = await setupTestEnv({ tag: 'upload-replace-', env });
  const destination = path.join(envContext.volumeDir, 'Nvm');
  await fs.mkdir(destination, { recursive: true });
  return destination;
};

const start = async () => {
  const routes = envContext.requireFresh('src/routes/upload');
  const { errorHandler } = envContext.requireFresh('src/middleware/errorHandler');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = ADMIN;
    next();
  });
  app.use('/api', routes);
  app.use(errorHandler);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
};

const readOnly = async (rulePath) => {
  const { setSettings } = envContext.requireFresh('src/services/settingsService');
  await setSettings({
    access: {
      rules: [{ path: rulePath, recursive: false, permissions: 'ro', appliesToAdmins: true }],
    },
  });
};

const direct = (base, name, content, query = {}) =>
  request(base)
    .post('/api/upload')
    .query({ uploadTo: 'Nvm', relativePath: name, ...query })
    .attach('filedata', Buffer.from(content), path.basename(name));

const encodeMetadata = (metadata) =>
  Object.entries(metadata)
    .map(([key, value]) => `${key} ${Buffer.from(String(value)).toString('base64')}`)
    .join(',');

const createChunked = (base, name, content, metadata = {}) =>
  request(base)
    .post('/api/upload/tus')
    .set('Tus-Resumable', '1.0.0')
    .set('Upload-Length', String(content.length))
    .set(
      'Upload-Metadata',
      encodeMetadata({ filename: name, relativePath: name, uploadTo: 'Nvm', ...metadata })
    );

const sendChunked = (base, location, content) =>
  request(base)
    .patch(new URL(location).pathname)
    .set('Tus-Resumable', '1.0.0')
    .set('Upload-Offset', '0')
    .set('Content-Type', 'application/offset+octet-stream')
    .send(content);

const visible = async (dir) =>
  (await fs.readdir(dir)).filter((name) => !name.startsWith('.')).sort();
const read = (dir, name) => fs.readFile(path.join(dir, name), 'utf8');

/** The contents kept as versions. */
const history = async () => {
  const db = await envContext.requireFresh('src/services/db').getDb();
  const versions = envContext.requireFresh('src/services/versions/operations');
  const rows = db.prepare('SELECT id FROM file_versions').all();
  return Promise.all(
    rows.map(async ({ id }) => {
      const { absolutePath } = await versions.locateVersion(id);
      return fs.readFile(absolutePath, 'utf8');
    })
  );
};

describe('replacing a file with a direct upload', () => {
  it('puts the new content under the same name and keeps the old as a version', async () => {
    const dir = await seed();
    await fs.writeFile(path.join(dir, 'a.txt'), 'old');
    const base = await start();

    const response = await direct(base, 'a.txt', 'new content', { onConflict: 'replace' });

    expect(response.status).toBe(200);
    expect(response.body[0]).toMatchObject({ name: 'a.txt', size: 11 });
    expect(await visible(dir)).toEqual(['a.txt']);
    expect(await read(dir, 'a.txt')).toBe('new content');
    expect(await history()).toEqual(['old']);
  });

  it.each([[undefined], ['undefined'], ['keepBoth'], ['']])(
    'never replaces when the upload says %j',
    async (onConflict) => {
      const dir = await seed();
      await fs.writeFile(path.join(dir, 'a.txt'), 'old');
      const base = await start();

      const response = await direct(base, 'a.txt', 'new', onConflict == null ? {} : { onConflict });

      expect(response.body[0].name).toBe('a (1).txt');
      expect(await read(dir, 'a.txt')).toBe('old');
    }
  );

  it('uploads normally when nothing holds the name any more', async () => {
    const dir = await seed();
    const base = await start();

    const response = await direct(base, 'a.txt', 'new', { onConflict: 'replace' });

    expect(response.body[0].name).toBe('a.txt');
    expect(await read(dir, 'a.txt')).toBe('new');
  });

  it('never replaces a folder holding the name', async () => {
    const dir = await seed();
    await fs.mkdir(path.join(dir, 'a.txt'));
    const base = await start();

    const response = await direct(base, 'a.txt', 'new', { onConflict: 'replace' });

    expect(response.body[0].name).toBe('a (1).txt');
    expect((await fs.stat(path.join(dir, 'a.txt'))).isDirectory()).toBe(true);
  });

  it('refuses a file the person may only read, and leaves it', async () => {
    const dir = await seed();
    await fs.writeFile(path.join(dir, 'a.txt'), 'old');
    await readOnly('Nvm/a.txt');
    const base = await start();

    const response = await direct(base, 'a.txt', 'new', { onConflict: 'replace' });

    expect(response.status).toBe(403);
    expect(await visible(dir)).toEqual(['a.txt']);
    expect(await read(dir, 'a.txt')).toBe('old');
  });

  it('keeps the replaced file when a later part of the request is refused', async () => {
    const dir = await seed({ MAX_DIRECT_UPLOAD_SIZE: '20' });
    await fs.writeFile(path.join(dir, 'a.txt'), 'old');
    const base = await start();

    const response = await request(base)
      .post('/api/upload')
      .query({ uploadTo: 'Nvm', onConflict: 'replace' })
      .attach('filedata', Buffer.from('new'), 'a.txt')
      .attach('filedata', Buffer.alloc(100, 'x'), 'too-big.txt');

    expect(response.status).toBe(413);
    expect(await visible(dir)).toEqual(['a.txt']);
    expect(await read(dir, 'a.txt')).toBe('new');
  });
});

describe('replacing a file with a chunked upload', () => {
  const chunked = async (base, name, content, metadata) => {
    const created = await createChunked(base, name, content, metadata);
    expect(created.status).toBe(201);
    return sendChunked(base, created.headers.location, content);
  };

  it('puts the new content under the same name and keeps the old as a version', async () => {
    const dir = await seed({ UPLOAD_CHUNKED_ENABLED: 'true' });
    await fs.writeFile(path.join(dir, 'a.txt'), 'old');
    const base = await start();

    const response = await chunked(base, 'a.txt', 'new content', { onConflict: 'replace' });

    expect(response.status).toBe(204);
    expect(await visible(dir)).toEqual(['a.txt']);
    expect((await fs.readdir(dir)).filter((name) => name.endsWith('.uploading'))).toEqual([]);
    expect(await read(dir, 'a.txt')).toBe('new content');
    expect(await history()).toEqual(['old']);
  });

  it('does the same when the cache is on another filesystem', async () => {
    const dir = await seed({ UPLOAD_CHUNKED_ENABLED: 'true' });
    await fs.writeFile(path.join(dir, 'a.txt'), 'old');
    const base = await start();
    const created = await createChunked(base, 'a.txt', 'new content', { onConflict: 'replace' });

    const { link } = fs;
    const uploadId = created.headers.location.split('/').pop();
    let refused = 0;
    fs.link = async (source, target) => {
      if (String(source).endsWith(uploadId)) {
        refused += 1;
        throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
      }
      return link(source, target);
    };
    let response;
    try {
      response = await sendChunked(base, created.headers.location, 'new content');
    } finally {
      fs.link = link;
    }

    expect(refused).toBe(1);
    expect(response.status).toBe(204);
    expect(await visible(dir)).toEqual(['a.txt']);
    expect(await read(dir, 'a.txt')).toBe('new content');
    expect(await history()).toEqual(['old']);
  });

  it('never replaces when the client sends the field empty', async () => {
    const dir = await seed({ UPLOAD_CHUNKED_ENABLED: 'true' });
    await fs.writeFile(path.join(dir, 'a.txt'), 'old');
    const base = await start();

    await chunked(base, 'a.txt', 'new', { onConflict: 'undefined' });

    expect(await visible(dir)).toEqual(['a (1).txt', 'a.txt']);
    expect(await read(dir, 'a.txt')).toBe('old');
  });

  it('refuses a file the person may only read before any byte is sent', async () => {
    const dir = await seed({ UPLOAD_CHUNKED_ENABLED: 'true' });
    await fs.writeFile(path.join(dir, 'a.txt'), 'old');
    await readOnly('Nvm/a.txt');
    const base = await start();

    const created = await createChunked(base, 'a.txt', 'new', { onConflict: 'replace' });

    expect(created.status).toBe(403);
    expect(await read(dir, 'a.txt')).toBe('old');
  });
});

describe('asking which names are taken', () => {
  const ask = (base, body) => request(base).post('/api/upload/conflicts').send(body);

  it('answers files and folders that are there, and nothing for the rest', async () => {
    const dir = await seed();
    await fs.writeFile(path.join(dir, 'a.txt'), 'old');
    await fs.mkdir(path.join(dir, 'Photos'));
    await fs.writeFile(path.join(dir, 'Photos', 'b.jpg'), '12345');
    const base = await start();

    const response = await ask(base, {
      uploadTo: 'Nvm',
      paths: ['a.txt', 'free.txt', 'Photos', 'Photos/b.jpg', 'a.txt/inside'],
    });

    expect(response.status).toBe(200);
    expect(response.body.conflicts).toEqual([
      { path: 'a.txt', kind: 'file', size: 3, modified: expect.any(String), canReplace: true },
      { path: 'Photos', kind: 'folder' },
      {
        path: 'Photos/b.jpg',
        kind: 'file',
        size: 5,
        modified: expect.any(String),
        canReplace: true,
      },
    ]);
  });

  it('says a read-only file cannot be replaced', async () => {
    const dir = await seed();
    await fs.writeFile(path.join(dir, 'a.txt'), 'old');
    await readOnly('Nvm/a.txt');
    const base = await start();

    const response = await ask(base, { uploadTo: 'Nvm', paths: ['a.txt'] });

    expect(response.body.conflicts[0].canReplace).toBe(false);
  });

  it('does not reveal what is hidden from the person', async () => {
    const dir = await seed();
    await fs.writeFile(path.join(dir, 'secret.txt'), 'old');
    const { setSettings } = envContext.requireFresh('src/services/settingsService');
    await setSettings({
      access: { rules: [{ path: 'Nvm/secret.txt', recursive: false, permissions: 'hidden' }] },
    });
    const base = await start();

    const response = await ask(base, { uploadTo: 'Nvm', paths: ['secret.txt'] });

    expect(response.body.conflicts).toEqual([]);
  });

  it('refuses paths that leave the folder, a missing list and one too long', async () => {
    await seed();
    await fs.writeFile(path.join(envContext.volumeDir, 'outside.txt'), 'x');
    const base = await start();

    const escaping = await ask(base, { uploadTo: 'Nvm', paths: ['../outside.txt'] });
    expect(escaping.body.conflicts ?? []).toEqual([]);
    expect((await ask(base, { uploadTo: 'Nvm' })).status).toBe(400);
    expect(
      (await ask(base, { uploadTo: 'Nvm', paths: Array.from({ length: 501 }, String) })).status
    ).toBe(400);
  });
});
