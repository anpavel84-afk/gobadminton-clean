/** Native server foundation. Disabled by default; does not imply client/device acceptance. */
export type NativeTransactionRequest = { clientId:string; redirectUri:string; codeChallenge:string; codeChallengeMethod:"S256"; state:string; returnPath?:string };
export type NativeTransactionResponse = { transactionId:string; expiresAt:string; browserStartUrl:string };
export type NativeExchangeRequest = { clientId:string; redirectUri:string; code:string; verifier:string };
export type NativeCredentials = { accessToken:string;refreshToken:string;tokenType:"Bearer";expiresIn:600;refreshExpiresAt:string;refreshAbsoluteExpiresAt:string;sessionId:string };
export type NativeMe = { id:string;displayName:string;locale:string;linkedProviders:string[];session:{id:string;audience:"consumer_native";transport:"bearer"} };

/** Management reauth never returns login credentials or accepts caller-selected actor IDs. */
export type NativeReauthTransactionRequest = Omit<NativeTransactionRequest, "returnPath"> & {
  operation: "oauth_detach"; provider: "vk" | "yandex";
};
export type NativeReauthExchangeRequest = NativeExchangeRequest & { transactionId: string };
export type NativeReauthProof = {
  transactionId: string; operation: "oauth_detach"; provider: "vk" | "yandex"; proof: string; expiresAt: string;
};
export type NativeDetachRequest = { transactionId: string; proof: string };
export type NativeDetachReceipt = {
  transactionId: string; operation: "oauth_detach"; provider: "vk" | "yandex"; status: "detached"; detachedAt: string;
};
export type NativeBridgeBinding = { ok: true } & ({ purpose: "login" } | { purpose: "native_reauth"|"native_attach"; provider: "vk" | "yandex" });

/** Attach verifies a new external identity but never changes the native account on callback. */
export type NativeAttachTransactionRequest = Omit<NativeTransactionRequest,"returnPath"> & {operation:"oauth_attach";provider:"vk"|"yandex"};
export type NativeAttachExchangeRequest = NativeExchangeRequest & {transactionId:string};
export type NativeAttachProof = {transactionId:string;operation:"oauth_attach";provider:"vk"|"yandex";proof:string;expiresAt:string};
export type NativeAttachRequest = {transactionId:string;proof:string};
export type NativeAttachReceipt = {transactionId:string;operation:"oauth_attach";provider:"vk"|"yandex";status:"linked";linkedAt:string};

export type NativeEmailChallenge = {operation:'email_link';challengeId:string;generation:number;expiresAt:string;resendAvailableAt:string;deliveryState:'queued'|'sent'|'delivery_failed'|'consumed'|'expired'};
export type NativeEmailIssueRequest = {email:string};
export type NativeEmailResendRequest = {expectedGeneration:number};
export type NativeEmailVerifyRequest = {expectedGeneration:number;code:string};
export type NativeEmailReceipt = {operation:'email_link';challengeId:string;generation:number;status:'linked'};
/** Only a committed native verify refusal, never a preflight/business error by itself. */
export type NativeEmailTerminalReceipt = {operation:'email_link';command:'verify';outcome:'refused';actorId:string;sessionId:string;key:string;challengeId:string;generation:number;recovery:'code'|'restart'};

/** Intentional same-account REMOVE, separate from email ADD and cookie CHANGE. */
export type NativeEmailUnlinkRequest = {expectedMethodId:string};
export type NativeEmailUnlinkReceipt = {operation:'email_unlink';status:'unlinked';expectedMethodId:string};
export type NativeEmailUnlinkTerminalReceipt = {operation:'email_unlink';outcome:'refused';actorId:string;sessionId:string;key:string;expectedMethodId:string};

export type NativeEmailChangePhase='email_change_current'|'email_change';
export type NativeEmailChangeChallenge={operation:NativeEmailChangePhase;expectedMethodId:string;challengeId:string;generation:number;expiresAt:string;resendAvailableAt:string;deliveryState:'queued'|'sent'|'delivery_failed'|'consumed'|'expired'};
export type NativeEmailChangeIssueRequest={expectedMethodId:string;email?:string;proofChallengeId?:string};
export type NativeEmailChangeReceipt={operation:'email_change_current';status:'proved';expectedMethodId:string;challengeId:string;generation:number;proofChallengeId:string;proofExpiresAt:string}|{operation:'email_change';status:'changed';expectedMethodId:string;challengeId:string;generation:number};
export type NativeEmailChangeTerminalReceipt={operation:NativeEmailChangePhase;command:'issue'|'resend'|'verify';outcome:'refused';actorId:string;sessionId:string;key:string;expectedMethodId:string;challengeId?:string;generation?:number;proofChallengeId?:string;recovery:'code'|'restart'};
