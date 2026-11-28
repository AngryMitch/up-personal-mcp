/**
 * The parts of Up's API resources this server reads, as documented at
 * https://developer.up.com.au (checked 28 November 2026). Fields the server
 * never reads are left out on purpose.
 */

export interface UpMoney {
  currencyCode: string;
  /** For example "-10.56". */
  value: string;
  /** For example -1056. */
  valueInBaseUnits: number;
}

interface Ref {
  data: { type: string; id: string } | null;
}

export interface UpAccount {
  type: "accounts";
  id: string;
  attributes: {
    displayName: string;
    accountType: "SAVER" | "TRANSACTIONAL" | "HOME_LOAN" | string;
    ownershipType: "INDIVIDUAL" | "JOINT" | string;
    balance: UpMoney;
  };
}

export interface UpTransaction {
  type: "transactions";
  id: string;
  attributes: {
    status: "HELD" | "SETTLED" | string;
    rawText: string | null;
    description: string;
    message: string | null;
    amount: UpMoney;
    foreignAmount: UpMoney | null;
    settledAt: string | null;
    createdAt: string;
    transactionType: string | null;
  };
  relationships: {
    account: { data: { type: string; id: string } };
    transferAccount: Ref;
    category: Ref;
    parentCategory: Ref;
    tags: { data: { type: string; id: string }[] };
  };
}

export interface UpCategory {
  type: "categories";
  id: string;
  attributes: { name: string };
  relationships: { parent: Ref };
}

export interface UpList<T> {
  data: T[];
  links?: { prev: string | null; next: string | null };
}
