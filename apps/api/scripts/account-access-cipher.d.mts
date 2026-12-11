export interface EncryptedAccountAccessPayload {
  version: 1;
  algorithm: "aes-256-gcm";
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface AccountAccessCipher {
  encrypt(value: unknown): EncryptedAccountAccessPayload;
  decrypt(value: unknown): unknown;
}

export function isAccountAccessEncryptionKey(value: unknown): value is string;
export function isEncryptedAccountAccessPayload(value: unknown): value is EncryptedAccountAccessPayload;
export function createAccountAccessCipher(encodedKey: string | undefined): AccountAccessCipher;
