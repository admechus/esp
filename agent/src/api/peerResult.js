// Only v1 acknowledgement fields cross the peer boundary.
export function receiptResult(value) {
  if (!value) return null;
  const { receiptId, messageId, envelopeId, senderKeyId, receiverAgent, sourceAgent,
    relayName, status, acceptedAt, readAt, createdAt, updatedAt } = value;
  return { receiptId, messageId, envelopeId, senderKeyId, receiverAgent, sourceAgent,
    relayName, status, acceptedAt, readAt, createdAt, updatedAt };
}

export function bundleResult(value) {
  const { bundleCreatedAt, messageCount, accepted, receipts, source } = value ?? {};
  return { bundleCreatedAt, messageCount,
    source: source ? { agentName: source.agentName, relayName: source.relayName } : null,
    accepted: Array.isArray(accepted) ? accepted.map(item => ({
      envelopeId: item?.envelopeId, messageId: item?.messageId, textPreview: item?.textPreview
    })) : [],
    receipts: Array.isArray(receipts) ? receipts.map(receiptResult) : [] };
}
