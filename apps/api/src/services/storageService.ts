import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env";

export function sanitizeFilename(name: string): string {
  return path.basename(name).replace(/[^a-zA-Z0-9._-]/g, "_") || "document";
}

function hashFileStream(filePath: string): Promise<{ fileHash: string; fileSize: number }> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    let fileSize = 0;
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      fileSize += buf.byteLength;
      hash.update(buf);
    });
    stream.on("end", () => resolve({ fileHash: hash.digest("hex"), fileSize }));
    stream.on("error", reject);
  });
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
    return this.assertWithinRoot(
      path.join(this.rootDir, "users", userId, documentId, versionId, sanitizeFilename(originalFilename))
    );
  }

  async savePrivateFile(
    tempPath: string,
    userId: string,
    documentId: string,
    versionId: string,
    originalFilename: string
  ): Promise<{ storagePath: string; fileHash: string; fileSize: number }> {
    const destPath = this.getVersionFilePath(userId, documentId, versionId, originalFilename);
    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
    try {
      await fs.promises.rename(tempPath, destPath);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "EXDEV") throw err;
      await fs.promises.copyFile(tempPath, destPath);
      await fs.promises.unlink(tempPath).catch(() => {});
    }
    const { fileHash, fileSize } = await hashFileStream(destPath);
    return { storagePath: destPath, fileHash, fileSize };
  }

  fileExists(storagePath: string): boolean {
    try {
      return fs.existsSync(this.assertWithinRoot(storagePath));
    } catch {
      return false;
    }
  }

  private async deleteDir(dirPath: string): Promise<number> {
    if (!fs.existsSync(dirPath)) return 0;
    let count = 0;
    const walk = async (dir: string) => {
      for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else count += 1;
      }
    };
    await walk(dirPath);
    await fs.promises.rm(dirPath, { recursive: true, force: true });
    return count;
  }

  deleteDocumentDir(userId: string, documentId: string): Promise<number> {
    return this.deleteDir(this.getDocumentDir(userId, documentId));
  }

  deleteVersionDir(userId: string, documentId: string, versionId: string): Promise<number> {
    return this.deleteDir(this.assertWithinRoot(path.join(this.getDocumentDir(userId, documentId), versionId)));
  }
}
