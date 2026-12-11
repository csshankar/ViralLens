import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env";

export function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base || "document";
}

export class StorageService {
  private readonly rootDir: string;

  constructor(rootDir = env.STORAGE_ROOT) {
    this.rootDir = path.resolve(rootDir);
  }

  ensureRoot(): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  private assertWithinRoot(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    if (!resolved.startsWith(this.rootDir + path.sep) && resolved !== this.rootDir) {
      throw new Error("Invalid storage path outside private root");
    }
    return resolved;
  }

  getDocumentDir(userId: string, documentId: string): string {
    return this.assertWithinRoot(path.join(this.rootDir, "users", userId, documentId));
  }

  getVersionFilePath(
    userId: string,
    documentId: string,
    versionId: string,
    originalFilename: string
  ): string {
    const safeName = sanitizeFilename(originalFilename);
    return this.assertWithinRoot(
      path.join(this.rootDir, "users", userId, documentId, versionId, safeName)
    );
  }

  async savePrivateFile(
    tempPath: string,
    userId: string,
    documentId: string,
    versionId: string,
    originalFilename: string
  ): Promise<{ storagePath: string; fileHash: string; fileSize: number }> {
    const destPath = this.getVersionFilePath(
      userId,
      documentId,
      versionId,
      originalFilename
    );
    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
    await fs.promises.copyFile(tempPath, destPath);
    await fs.promises.unlink(tempPath).catch(() => {});

    const buffer = await fs.promises.readFile(destPath);
    const fileHash = crypto.createHash("sha256").update(buffer).digest("hex");
    return {
      storagePath: destPath,
      fileHash,
      fileSize: buffer.byteLength,
    };
  }

  fileExists(storagePath: string): boolean {
    try {
      const safe = this.assertWithinRoot(storagePath);
      return fs.existsSync(safe);
    } catch {
      return false;
    }
  }

  async deleteVersionDir(
    userId: string,
    documentId: string,
    versionId: string
  ): Promise<number> {
    const dir = this.assertWithinRoot(
      path.join(this.rootDir, "users", userId, documentId, versionId)
    );
    if (!fs.existsSync(dir)) return 0;
    const files = await fs.promises.readdir(dir);
    await fs.promises.rm(dir, { recursive: true, force: true });
    return files.length;
  }

  async deleteDocumentDir(userId: string, documentId: string): Promise<number> {
    const docDir = this.getDocumentDir(userId, documentId);
    if (!fs.existsSync(docDir)) return 0;

    let fileCount = 0;
    const countFiles = async (dir: string): Promise<void> => {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await countFiles(full);
        } else {
          fileCount += 1;
        }
      }
    };
    await countFiles(docDir);
    await fs.promises.rm(docDir, { recursive: true, force: true });
    return fileCount;
  }
}
