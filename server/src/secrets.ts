import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Entry } from "@napi-rs/keyring";

// Anahtarlar birincil olarak işletim sistemi Kimlik Deposu'nda (Credential Manager) tutulur.
// Docker / headless Linux gibi keyring olmayan ortamlarda MAR_SECRETS_FILE yedeği kullanılır.
const SERVICE = "AgenticStudio";

function fallbackSecretsPath(): string {
  if (process.env.MAR_SECRETS_FILE?.trim()) {
    return process.env.MAR_SECRETS_FILE.trim();
  }
  if (process.env.MAR_DB_PATH?.trim()) {
    return join(dirname(process.env.MAR_DB_PATH.trim()), "secrets.json");
  }
  return join(process.cwd(), ".data", "secrets.json");
}

function preferFileStore(): boolean {
  return Boolean(process.env.MAR_SECRETS_FILE?.trim());
}

function readFallbackMap(): Record<string, string> {
  const path = fallbackSecretsPath();
  if (!existsSync(path)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeFallbackMap(map: Record<string, string>): void {
  const path = fallbackSecretsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(map, null, 2), { encoding: "utf8", mode: 0o600 });
}

function entry(account: string): Entry {
  return new Entry(SERVICE, account);
}

export function providerSecretAccount(providerId: string): string {
  return `provider:${providerId}`;
}

export function setSecret(account: string, value: string): void {
  if (!preferFileStore()) {
    try {
      entry(account).setPassword(value);
      return;
    } catch {
      // OS keyring kullanılamıyorsa dosya yedeğine düş.
    }
  }
  const map = readFallbackMap();
  map[account] = value;
  writeFallbackMap(map);
}

export function getSecret(account: string): string | null {
  if (!preferFileStore()) {
    try {
      const value = entry(account).getPassword();
      if (value != null) {
        return value;
      }
    } catch {
      // OS keyring kullanılamıyorsa dosya yedeğine düş.
    }
  }
  const map = readFallbackMap();
  return typeof map[account] === "string" ? map[account] : null;
}

export function deleteSecret(account: string): void {
  if (!preferFileStore()) {
    try {
      entry(account).deletePassword();
    } catch {
      // Kayıt yoksa veya keyring kullanılamıyorsa yedeği de temizle.
    }
  }
  const map = readFallbackMap();
  if (account in map) {
    delete map[account];
    writeFallbackMap(map);
  }
}
