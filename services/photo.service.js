// Photos of homes and repairs. Each one is redrawn before it is kept, which
// proves it really is a picture, trims it to a sensible size and drops hidden
// details such as where it was taken. Names cannot be guessed. Documents
// (leases, IDs) never come through here and are never served without a login.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');

const folder = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'), 'photos');
const MAX = 6;

const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: MAX } }).array('photos', MAX);
const TROUBLE = { LIMIT_FILE_SIZE: 'Each photo can be up to 10 MB', LIMIT_FILE_COUNT: `You can add up to ${MAX} photos`, LIMIT_UNEXPECTED_FILE: `You can add up to ${MAX} photos` };

exports.accept = (req, res, next) => receive(req, res, (err) => (err ? res.status(400).json({ error: TROUBLE[err.code] || 'That photo could not be read' }) : next()));

exports.keep = async (files, origin) => {
  await fs.promises.mkdir(folder, { recursive: true });
  const drawn = await Promise.all(files.map((f) => sharp(f.buffer, { limitInputPixels: 60e6 }).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer()));
  return Promise.all(drawn.map(async (picture) => {
    const name = `${crypto.randomBytes(16).toString('hex')}.webp`;
    await fs.promises.writeFile(path.join(folder, name), picture);
    return `${origin}/photos/${name}`;
  }));
};

exports.serve = express.Router().get('/:name', (req, res) => {
  if (!/^[a-f0-9]{32}\.webp$/.test(req.params.name)) return res.status(404).end();
  res.set({ 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Content-Type-Options': 'nosniff' });
  return res.sendFile(path.join(folder, req.params.name), { maxAge: '365d', immutable: true }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
});

// Only links to photos kept here, or on the web over https, may be saved on a record.
exports.clean = (list) => (Array.isArray(list) ? list.filter((p) => typeof p === 'string' && p.length < 500 && (/\/photos\/[a-f0-9]{32}\.webp$/.test(p) || /^https:\/\//.test(p))).slice(0, MAX) : []);
