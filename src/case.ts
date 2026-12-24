import type { Catalog, Scenario } from './types.ts';
import type { Persona } from './fix.ts';

/** cases/ 아래 파일 하나의 모양 */
export interface CaseFile {
  title: string;
  /** 시연 화면의 버튼 이름과 한두 문장 소개 */
  label?: string;
  lead?: string;
  kind: 'demo' | 'real';
  note: string;
  /** 이번에 새로 내놓는 혜택 */
  added: string[];
  /** 한 사람이 분석 기간에 가져가도 괜찮다고 보는 금액 */
  allowance: number;
  assumed?: string[];
  sources?: string[];
  expect?: { verdict: string; profit?: number; txAmount?: number };
  catalog: Catalog;
  scenario: Scenario;
  personas?: Persona[];
}
