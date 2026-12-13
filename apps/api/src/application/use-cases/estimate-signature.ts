import type { Estimate, EstimateVersion } from "@reformapro/domain/entities";
import { ConflictError } from "@reformapro/domain/errors";
import type { ISignatureCrypto } from "../../infrastructure/crypto/crypto.service.js";

export async function verifySignedEstimateVersion(
  crypto: ISignatureCrypto,
  estimate: Estimate,
  version: EstimateVersion,
) {
  const token = typeof version.firma?.token === "string" ? version.firma.token : "";
  const storedHash = typeof version.firma?.hash === "string" ? version.firma.hash : "";
  const signedAt = typeof version.firma?.fechaFirma === "string" ? Date.parse(version.firma.fechaFirma) : NaN;
  const currentHash = await crypto.hashDocument(JSON.stringify({ estimateId: estimate.id, version: version.version, snapshot: version.snapshot }));
  if (!token || !storedHash || currentHash.value !== storedHash || !Number.isFinite(signedAt) ||
    !(await crypto.verifySignatureToken(token, estimate.id, estimate.clienteId, signedAt, storedHash))) {
    throw new ConflictError("No se ha podido verificar la integridad de la firma");
  }
}
