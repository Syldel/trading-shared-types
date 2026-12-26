import type { IndicatorSubFieldDefinition } from '../indicators/indicator-subfields.js';

export interface IndicatorOption<T extends string | number> {
  label: string;
  value: T;
}

interface IndicatorParameterBase {
  name: string;
  label: string;
}

export interface NumberIndicatorParameter extends IndicatorParameterBase {
  type: 'number';
  defaultValue: number;
  /** La validation refuse une valeur plus petite (`INVALID_INDICATOR_PARAM`). */
  min?: number;
  max?: number;
  step?: number;
  /** Un nombre entier, comme toute période : la validation refuse une valeur à virgule. */
  integer?: boolean;
}

export interface StringIndicatorParameter extends IndicatorParameterBase {
  type: 'string';
  defaultValue: string;
  placeholder?: string;
}

export interface SelectIndicatorParameter<
  T extends string | number = string,
> extends IndicatorParameterBase {
  type: 'select';
  defaultValue: T;
  options: IndicatorOption<T>[];
}

export type IndicatorParameter =
  | NumberIndicatorParameter
  | StringIndicatorParameter
  | SelectIndicatorParameter;

export type IndicatorSubField = IndicatorSubFieldDefinition;

export interface IndicatorMetadata {
  name: string;
  label: string;
  overlay: boolean;
  parameters: IndicatorParameter[];
  subFields?: readonly IndicatorSubField[];
}
