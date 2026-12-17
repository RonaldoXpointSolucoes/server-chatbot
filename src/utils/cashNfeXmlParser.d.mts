export interface NfePartySupplier {
  cnpj: string;
  name: string;
  tradeName: string;
  uf: string;
}

export interface NfePartyRecipient {
  cnpj: string;
  name: string;
}

export interface NfeTotals {
  productsCents: number;
  discountCents: number;
  freightCents: number;
  ipiCents: number;
  stCents: number;
  fcpstCents: number;
  otherCents: number;
  invoiceTotalCents: number;
  bonificationCents: number;
  netPayableCents: number;
}

export interface NfeInstallment {
  number: string;
  dueDate: string;
  amountCents: number;
}

export interface NfeParsedItem {
  nItem: number;
  cProd: string;
  cEAN: string;
  cEANTrib: string;
  xProd: string;
  ncm: string;
  cfop: string;
  isBonification: boolean;
  uCom: string;
  qCom: number;
  vUnComCents: number;
  vProdCents: number;
  vDescCents: number;
  vFreteCents: number;
  vIpiCents: number;
  vStCents: number;
  vFcpStCents: number;
  vOutroCents: number;
  netTotalCents: number;
  uTrib: string;
  qTrib: number;
  vUnTribCents: number;
  conversionFactor: number;
  effectiveUnitCostCents: number;
  effectiveCommercialUnitCostCents: number;
}

export interface NfeParsedDocument {
  ok: boolean;
  errorMessage?: string;
  accessKey: string;
  nfeNumber: string;
  serie: string;
  model: string;
  issueDate: string;
  issuedAt: string;
  supplier: NfePartySupplier;
  recipient: NfePartyRecipient;
  totals: NfeTotals;
  installments: NfeInstallment[];
  items: NfeParsedItem[];
}

export function parseNfeXmlDocument(xmlText: string | Uint8Array, fileName?: string): NfeParsedDocument;
