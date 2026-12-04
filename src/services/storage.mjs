import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { safeId, detectImageMime } from '../core/sanitize.mjs';

const VALID_SHEET_EXTS = new Set(['.pdf', '.png', '.jpg', '.webp']);

export function writeAtomicSync(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

function dirSizeBytes(dirPath) {
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const ent of entries) {
    const full = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      total += dirSizeBytes(full);
    } else if (ent.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // Ignore vanished temp file
      }
    }
  }
  return total;
}

export function createStorageService(config) {
  const tenantsRoot = path.resolve(config.tenantsDir);

  function assertTenantRoot(tenantId) {
    if (!safeId(tenantId)) {
      const err = new Error('Invalid tenantId');
      err.code = 'invalid_path';
      throw err;
    }
    const resolved = path.resolve(tenantsRoot, tenantId);
    if (!resolved.startsWith(tenantsRoot + path.sep)) {
      const err = new Error('Forbidden tenant path');
      err.code = 'forbidden';
      throw err;
    }
    return resolved;
  }

  function tenantSheetsDir(tenantId) {
    return path.join(assertTenantRoot(tenantId), 'sheets');
  }

  function songSheetDir(tenantId, songId) {
    if (!safeId(songId)) {
      const err = new Error('Invalid songId');
      err.code = 'invalid_path';
      throw err;
    }
    const sheetsRoot = tenantSheetsDir(tenantId);
    const resolved = path.resolve(sheetsRoot, songId);
    if (!resolved.startsWith(sheetsRoot + path.sep)) {
      const err = new Error('Forbidden song path');
      err.code = 'forbidden';
      throw err;
    }
    return resolved;
  }

  function resolveSheetFilePath(tenantId, songId, fileId, ext) {
    if (!safeId(fileId) || !VALID_SHEET_EXTS.has(ext)) {
      const err = new Error('Invalid sheet path');
      err.code = 'invalid_path';
      throw err;
    }
    const songDir = songSheetDir(tenantId, songId);
    const resolved = path.resolve(songDir, fileId + ext);
    if (!resolved.startsWith(songDir + path.sep)) {
      const err = new Error('Forbidden sheet path');
      err.code = 'forbidden';
      throw err;
    }
    return resolved;
  }

  function tipFilePath(tenantId) {
    return path.join(assertTenantRoot(tenantId), 'tip.img');
  }

  function ensureTenantDirs(tenantId) {
    fs.mkdirSync(tenantSheetsDir(tenantId), { recursive: true });
  }

  function saveSheetFile(tenantId, songId, fileId, ext, buf) {
    const filePath = resolveSheetFilePath(tenantId, songId, fileId, ext);
    writeAtomicSync(filePath, buf);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return { filePath, size: buf.length, sha256 };
  }

  function deleteSheetFile(tenantId, songId, fileId, ext) {
    try {
      const filePath = resolveSheetFilePath(tenantId, songId, fileId, ext);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return true;
    } catch {
      return false;
    }
  }

  function cleanupSongSheets(tenantId, songId) {
    try {
      const dir = songSheetDir(tenantId, songId);
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  function cleanupTenantDir(tenantId) {
    try {
      const dir = assertTenantRoot(tenantId);
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  function saveTipImage(tenantId, buf, mime) {
    const target = tipFilePath(tenantId);
    writeAtomicSync(target, buf);
    const stat = fs.statSync(target);
    return {
      hasTipQr: true,
      mime: mime || detectImageMime(buf) || 'image/png',
      size: stat.size,
      updatedAt: Math.floor(stat.mtimeMs),
    };
  }

  function deleteTipImage(tenantId) {
    const target = tipFilePath(tenantId);
    try {
      if (fs.existsSync(target)) fs.unlinkSync(target);
      return true;
    } catch {
      return false;
    }
  }

  function inspectTipImage(tenantId) {
    const target = tipFilePath(tenantId);
    try {
      const stat = fs.statSync(target);
      if (!stat.isFile() || stat.size === 0) {
        return { hasTipQr: false, mime: 'image/png', size: 0, updatedAt: null, filePath: target };
      }
      const fd = fs.openSync(target, 'r');
      const head = Buffer.alloc(16);
      const bytesRead = fs.readSync(fd, head, 0, 16, 0);
      fs.closeSync(fd);
      const mime = detectImageMime(head.subarray(0, bytesRead)) || 'image/png';
      return {
        hasTipQr: true,
        mime,
        size: stat.size,
        updatedAt: Math.floor(stat.mtimeMs),
        filePath: target,
      };
    } catch {
      return { hasTipQr: false, mime: 'image/png', size: 0, updatedAt: null, filePath: target };
    }
  }

  function measureDiskUsage() {
    let dbBytes = 0;
    let walBytes = 0;
    try {
      if (config.dbPath && config.dbPath !== ':memory:') {
        if (fs.existsSync(config.dbPath)) dbBytes = fs.statSync(config.dbPath).size;
        if (fs.existsSync(config.dbPath + '-wal')) walBytes = fs.statSync(config.dbPath + '-wal').size;
      }
    } catch {
      // Ignore transient stat error
    }
    const tenantsBytes = dirSizeBytes(tenantsRoot);
    return {
      dbBytes,
      walBytes,
      tenantsBytes,
      totalBytes: dbBytes + walBytes + tenantsBytes,
    };
  }

  return {
    tenantsRoot,
    assertTenantRoot,
    tenantSheetsDir,
    songSheetDir,
    resolveSheetFilePath,
    tipFilePath,
    ensureTenantDirs,
    saveSheetFile,
    deleteSheetFile,
    cleanupSongSheets,
    cleanupTenantDir,
    saveTipImage,
    deleteTipImage,
    inspectTipImage,
    measureDiskUsage,
  };
}
