export interface RedEnvelope {
  id: string;
  creatorUsername: string;
  type: string;
  totalAmount: string;
  remainingAmount: string;
  totalCount: number;
  remainingCount: number;
  greeting: string;
  status: string;
  expiresAt: string;
}

export interface RedEnvelopeClaim {
  id: string;
  redEnvelopeId: string;
  username: string;
  amount: string;
  claimedAt: string;
}

export interface RedEnvelopeDetail {
  envelope: RedEnvelope;
  claims: RedEnvelopeClaim[];
  userClaimed?: RedEnvelopeClaim;
}

export interface RedEnvelopeClaimResult {
  amount: string;
  envelope: RedEnvelope;
}
