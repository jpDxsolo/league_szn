import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import './Select.css';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Heading for a run of options; consecutive options with the same group are listed under it. */
  group?: string;
}

export interface SelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  /** Accessible name. Required because there is no visible label element. */
  label: string;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/** Radix rejects an empty item value, but "" is the usual "All" filter here. */
const EMPTY_VALUE = '__ui-select-empty__';

function toRadixValue(value: string): string {
  return value === '' ? EMPTY_VALUE : value;
}

function fromRadixValue(value: string): string {
  return value === EMPTY_VALUE ? '' : value;
}

function renderItem(option: SelectOption) {
  return (
    <RadixSelect.Item
      key={option.value}
      value={toRadixValue(option.value)}
      disabled={option.disabled}
      className="ui-select__item"
    >
      <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
      <RadixSelect.ItemIndicator className="ui-select__check">
        <Check aria-hidden="true" size={16} />
      </RadixSelect.ItemIndicator>
    </RadixSelect.Item>
  );
}

/** Splits options into runs that share a group, keeping their order. */
function toRuns(options: SelectOption[]): { group?: string; options: SelectOption[] }[] {
  const runs: { group?: string; options: SelectOption[] }[] = [];
  for (const option of options) {
    const last = runs[runs.length - 1];
    if (last && last.group === option.group) last.options.push(option);
    else runs.push({ group: option.group, options: [option] });
  }
  return runs;
}

export default function Select({ value, onValueChange, options, label, placeholder, disabled, id, className = '' }: SelectProps) {
  const hasEmptyOption = options.some((option) => option.value === '');
  const radixValue = value === '' && !hasEmptyOption ? undefined : toRadixValue(value);

  return (
    <RadixSelect.Root
      value={radixValue}
      onValueChange={(nextValue) => onValueChange(fromRadixValue(nextValue))}
      disabled={disabled}
    >
      <RadixSelect.Trigger id={id} className={`ui-select__trigger ${className}`.trim()} aria-label={label}>
        <RadixSelect.Value placeholder={placeholder} />
        <RadixSelect.Icon className="ui-select__icon">
          <ChevronDown aria-hidden="true" size={18} />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content className="ui-select__content" position="popper" sideOffset={6}>
          <RadixSelect.Viewport className="ui-select__viewport">
            {toRuns(options).map((run, index) => (run.group === undefined
              ? run.options.map(renderItem)
              : (
                <RadixSelect.Group key={`group-${index}-${run.group}`}>
                  <RadixSelect.Label className="ui-select__label">{run.group}</RadixSelect.Label>
                  {run.options.map(renderItem)}
                </RadixSelect.Group>
              )))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
