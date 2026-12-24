/** 돈과 포인트는 모두 1원(1포인트) 단위 정수로 다룬다. 소수는 쓰지 않는다. */

export interface Asset {
  id: string;
  name: string;
  /** 1단위를 원으로 볼 때의 액면가. 회사별 손익을 나눌 때만 쓴다. */
  face?: number;
}

/** 카드 같은 결제 수단. 현금으로 사는 단계에만 붙는다. */
export interface Instrument {
  id: string;
  name: string;
  issuer: string;
  /** 결제하고 며칠 뒤에 현금이 빠져나가는지. 체크카드는 0. */
  floatDays?: number;
  /** 아직 청구되지 않은 결제액의 상한 */
  creditLimit?: number;
  /** 이 태그가 붙은 결제는 전월 실적에서 뺀다. */
  spendExcludeTags?: string[];
}

/** 자산 하나를 다른 자산으로 바꾸는 행동. 구매, 전환, 환불, 출금이 모두 단계다. */
export interface Step {
  id: string;
  name: string;
  operator: string;
  from: string;
  to: string;
  /** 1묶음마다 from을 inLot만큼 내고 to를 outLot만큼 받는다. */
  inLot: number;
  outLot: number;
  /** 거래 한 번마다 받는 쪽에서 떼는 고정 수수료 */
  feePerTx?: number;
  minUnits?: number;
  maxUnits: number;
  maxTxPerDay?: number;
  maxUnitsPerMonth?: number;
  delayDays?: number;
  tags?: string[];
  /** 쓸 수 있는 결제 수단. 비우면 자산으로 직접 낸다. */
  payWith?: string[];
}

export type Reward =
  | { kind: 'rate'; bp: number }
  | { kind: 'fixed'; amount: number }
  /** 결제액을 modulus로 나눈 나머지를 돌려준다(잔돈 적립). */
  | { kind: 'remainder'; modulus: number };

export interface Benefit {
  id: string;
  name: string;
  funder: string;
  match: { instruments?: string[]; steps?: string[]; tags?: string[]; excludeTags?: string[] };
  reward: Reward;
  payAsset: string;
  minAmount?: number;
  perTxCap?: number;
  monthlyCap?: number;
  monthlyCount?: number;
  /** 지난달 이 결제 수단으로 amount 이상 써야 받는다. */
  requiresSpend?: { instrument: string; amount: number };
  /** 같은 그룹의 혜택은 거래 하나에 하나만 적용된다. */
  stackGroup?: string;
  /** 여러 혜택이 함께 쓰는 월 한도(통합 할인 한도). capGroups의 id */
  capGroup?: string;
  delayDays?: number;
}

export interface Catalog {
  name: string;
  description?: string;
  cash: string;
  assets: Asset[];
  instruments: Instrument[];
  steps: Step[];
  benefits: Benefit[];
  capGroups?: { id: string; name: string; monthlyCap: number }[];
}

export interface Scenario {
  capital: number;
  days: number;
  /** 한 달의 길이. 기본 30일. 전수 탐색처럼 짧은 기간에 달이 바뀌는 상황을 시험할 때만 줄인다. */
  monthDays?: number;
  /** 분석 시작 전 달의 실적. 이미 실적을 채운 고객을 가정할 때 쓴다. */
  priorSpend?: Record<string, number>;
  /**
   * 고리와 상관없이 매달 원래 쓰는 카드 금액. 실적에만 더하고 현금은 건드리지 않는다.
   * 이 값을 0으로 두면 "실적에서 상품권 제외"가 완벽한 방어로 보이지만, 실제 고객은 장보기로 실적을 채운다.
   */
  everydaySpend?: Record<string, number>;
  /** 단계에 하루 횟수 제한이 없을 때 쓰는 값 */
  defaultTxPerDay?: number;
}

export interface Tx {
  day: number;
  step: string;
  instrument: string | null;
  units: number;
  claims: string[];
}

export const monthLength = (s: Scenario): number => s.monthDays ?? 30;
