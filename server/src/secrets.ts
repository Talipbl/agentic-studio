import { Entry } from "@napi-rs/keyring";

// Anahtarlar Windows Kimlik Deposu'nda (Credential Manager) tutulur.
// Veritabanına ya da düz metin dosyaya yazılmaz.
const SERVICE = "MultiAgentRAG";

function entry(account: string): Entry {
  return new Entry(SERVICE, account);
}

export function providerSecretAccount(providerId: string): string {
  return `provider:${providerId}`;
}

export function setSecret(account: string, value: string): void {
  entry(account).setPassword(value);
}

export function getSecret(account: string): string | null {
  return entry(account).getPassword() ?? null;
}

export function deleteSecret(account: string): void {
  try {
    entry(account).deletePassword();
  } catch {
    // Kayıt yoksa silme işi zaten tamamlanmış sayılır.
  }
}
