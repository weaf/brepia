import React, { useEffect, useState } from 'react';
import { Parameter } from '@shared/types';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  validateParameterValue,
  isMeasurementParameter,
  cssToHex,
} from '@/utils/parameterUtils';
import { ParameterSlider } from '@/components/parameter/ParameterSlider';
import { Label } from '@/components/ui/label';
import { ColorPicker } from '@/components/parameter/ColorPicker';
import { ChevronDown } from 'lucide-react';

export function ParameterInput({
  param,
  handleCommit,
}: {
  param: Parameter;
  handleCommit: (param: Parameter, value: Parameter['value']) => void;
}) {
  const [paramState, setParamState] = useState<Parameter>(param);

  useEffect(() => {
    setParamState(param);
  }, [param]);

  const onEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
    }
  };

  const handleValueChange = (value: Parameter['value']) => {
    setParamState({ ...paramState, value });
  };

  const handleValueCommit = (value: Parameter['value']) => {
    setParamState({ ...paramState, value });
    handleCommit(paramState, value);
  };

  // OpenSCAD Customizer enum options are one constrained choice. Use a native
  // select so long labels occupy one line and mobile devices get a compact,
  // touch-friendly system picker instead of wrapping segmented buttons.
  if (paramState.options && paramState.options.length > 0) {
    const options = paramState.options;
    const currentValue = String(paramState.value);
    const currentOption = options.find(
      (option) => String(option.value) === currentValue,
    );
    const currentLabel = currentOption?.label ?? currentValue;

    return (
      <div className="grid w-full min-w-0 grid-cols-[80px_minmax(0,1fr)] items-center gap-3">
        <Label
          htmlFor={paramState.name}
          className="text-adam-neutral-300 min-w-0 text-xs font-normal"
          title={paramState.displayName}
        >
          {paramState.displayName}
        </Label>
        <div className="relative min-w-0">
          <select
            id={paramState.name}
            name={paramState.name}
            aria-label={paramState.displayName}
            value={currentValue}
            title={currentLabel}
            onChange={(event) => {
              const selected = options.find(
                (option) => String(option.value) === event.target.value,
              );
              if (selected) handleValueCommit(selected.value);
            }}
            className="border-adam-neutral-700 bg-adam-neutral-900 text-adam-text-primary hover:border-adam-neutral-500 focus-visible:ring-adam-blue h-9 w-full min-w-0 appearance-none overflow-hidden rounded-md border py-1 pr-8 pl-3 text-xs text-ellipsis whitespace-nowrap transition-colors outline-none focus-visible:ring-2"
          >
            {!currentOption && (
              <option value={currentValue} disabled>
                {currentValue} (not in options)
              </option>
            )}
            {options.map((option) => (
              <option key={String(option.value)} value={String(option.value)}>
                {option.label ?? String(option.value)}
              </option>
            ))}
          </select>
          <ChevronDown
            className="text-adam-neutral-400 pointer-events-none absolute top-1/2 right-2.5 h-4 w-4 -translate-y-1/2"
            aria-hidden="true"
          />
        </div>
      </div>
    );
  }
  if (!paramState.type || paramState.type === 'number') {
    return (
      <div className="grid w-full grid-cols-[80px_1fr] items-center gap-3">
        <Label
          className="text-adam-neutral-300 overflow-hidden text-xs font-normal text-ellipsis"
          htmlFor={paramState.name}
        >
          {paramState.displayName}
        </Label>
        <div className="flex w-full items-center gap-3">
          <ParameterSlider
            param={paramState}
            onValueChange={handleValueChange}
            onValueCommit={handleValueCommit}
          />
          <div className="flex shrink-0 items-center gap-2">
            <Input
              id={paramState.name}
              name={paramState.name}
              autoComplete="off"
              className="bg-adam-neutral-800 text-adam-text-primary selection:bg-adam-blue/50 [@media(hover:hover)]:hover:bg-adam-neutral-700 h-6 w-14 rounded-lg px-2 text-left text-xs transition-colors selection:text-white focus:outline-hidden"
              value={String(paramState.value)}
              onKeyDown={onEnter}
              onChange={(e) => handleValueChange(e.target.value)}
              onFocus={(e) => e.target.select()}
              onBlur={() => {
                handleValueCommit(
                  validateParameterValue(paramState, paramState.value),
                );
              }}
            />
            <span className="text-adam-neutral-300 ml-1 w-6 text-left text-xs">
              {isMeasurementParameter(paramState) ? 'mm' : ''}
            </span>
          </div>
        </div>
      </div>
    );
  }
  if (param.type === 'boolean') {
    return (
      <div className="grid w-full grid-cols-[80px_1fr] items-center gap-3">
        <Label
          className="text-adam-neutral-300 overflow-hidden text-xs font-normal text-ellipsis"
          htmlFor={paramState.name}
        >
          {paramState.displayName}
        </Label>
        <Switch
          id={paramState.name}
          name={paramState.name}
          checked={Boolean(paramState.value)}
          onCheckedChange={(checked) => handleValueCommit(checked)}
        />
      </div>
    );
  }
  if (param.type === 'string') {
    const currentValue = String(paramState.value);
    const hex = cssToHex(currentValue);
    const isColor = hex !== '';
    if (isColor) {
      // Strip the redundant "Color" suffix — the whole color section groups
      // these together and the swatch/hex already signal it's a color. Keeps
      // the 80px label column from wrapping multi-word names to two lines.
      const labelText =
        paramState.displayName.replace(/\s*color$/i, '').trim() ||
        paramState.displayName;
      return (
        <div className="grid w-full grid-cols-[80px_1fr] items-center gap-3">
          <Label
            className="text-adam-neutral-300 overflow-hidden text-xs font-normal text-ellipsis"
            htmlFor={paramState.name}
            title={paramState.displayName}
          >
            {labelText}
          </Label>
          <ColorPicker
            color={hex}
            onChange={(next) => handleValueCommit(next.toUpperCase())}
          />
        </div>
      );
    }
    return (
      <div className="grid w-full grid-cols-[80px_1fr] items-center gap-3">
        <Label
          className="text-adam-neutral-300 overflow-hidden text-xs font-normal text-ellipsis"
          htmlFor={paramState.name}
        >
          {paramState.displayName}
        </Label>
        <Input
          id={paramState.name}
          name={paramState.name}
          autoComplete="off"
          className="bg-adam-neutral-800 text-adam-text-primary selection:bg-adam-blue/50 [@media(hover:hover)]:hover:bg-adam-neutral-700 h-6 w-full min-w-0 rounded-md px-2 text-left text-xs transition-colors selection:text-white focus:outline-hidden"
          value={currentValue}
          onChange={(e) => handleValueChange(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => handleValueCommit(paramState.value)}
          onKeyDown={onEnter}
        />
      </div>
    );
  }
  if (paramState.type === 'string[]') {
    if (Array.isArray(paramState.value)) {
      return (
        <div className="grid w-full grid-cols-[80px_1fr] items-start gap-3">
          <Label
            className="text-adam-neutral-300 overflow-hidden pt-2 text-xs font-normal text-ellipsis"
            htmlFor={paramState.name}
          >
            {paramState.displayName}
          </Label>
          <div className="flex w-full flex-col gap-2">
            {paramState.value.map((value, index) => (
              <Input
                key={index}
                id={`${paramState.name}-${index}`}
                name={paramState.name}
                autoComplete="off"
                className="bg-adam-neutral-800 text-adam-text-primary selection:bg-adam-blue/50 [@media(hover:hover)]:hover:bg-adam-neutral-700 h-6 w-full min-w-0 rounded-md px-2 text-left text-xs transition-colors selection:text-white focus:outline-hidden"
                value={String(value)}
                onKeyDown={onEnter}
                onFocus={(e) => e.target.select()}
                onChange={(e) =>
                  handleValueChange(
                    (paramState.value as string[]).map(
                      (itemValue, itemIndex) =>
                        itemIndex === index ? e.target.value : itemValue,
                    ),
                  )
                }
                onBlur={(e) =>
                  handleValueCommit(
                    (paramState.value as string[]).map(
                      (itemValue, itemIndex) =>
                        itemIndex === index ? e.target.value : itemValue,
                    ),
                  )
                }
              />
            ))}
          </div>
        </div>
      );
    }
  }
  if (paramState.type === 'number[]') {
    if (Array.isArray(paramState.value)) {
      return (
        <div className="grid w-full grid-cols-[80px_1fr] items-start gap-3">
          <Label
            className="text-adam-neutral-300 overflow-hidden pt-2 text-xs font-normal text-ellipsis"
            htmlFor={paramState.name}
          >
            {paramState.displayName}
          </Label>
          <div className="flex w-full flex-col gap-2">
            {paramState.value.map((value, index) => {
              const itemParam = {
                ...paramState,
                defaultValue: Array.isArray(paramState.defaultValue)
                  ? paramState.defaultValue[index]
                  : paramState.defaultValue,
                value: value,
              };

              return (
                <div key={index} className="flex w-full items-center gap-3">
                  <ParameterSlider
                    param={itemParam}
                    onValueChange={(newValue) =>
                      handleValueChange(
                        (paramState.value as number[]).map(
                          (itemValue, itemIndex) =>
                            itemIndex === index ? newValue : itemValue,
                        ),
                      )
                    }
                    onValueCommit={(newValue) =>
                      handleValueCommit(
                        (paramState.value as number[]).map(
                          (itemValue, itemIndex) =>
                            itemIndex === index ? newValue : itemValue,
                        ),
                      )
                    }
                  />
                  <div className="flex items-center gap-2">
                    <Input
                      id={`${paramState.name}-${index}`}
                      name={paramState.name}
                      autoComplete="off"
                      className="bg-adam-neutral-800 text-adam-text-primary selection:bg-adam-blue/50 [@media(hover:hover)]:hover:bg-adam-neutral-700 h-6 w-14 rounded-md px-2 text-left text-xs transition-colors selection:text-white focus:outline-hidden"
                      value={String(value)}
                      onKeyDown={onEnter}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) =>
                        handleValueChange(
                          (paramState.value as number[]).map(
                            (itemValue, itemIndex) =>
                              itemIndex === index
                                ? Number(e.target.value)
                                : itemValue,
                          ),
                        )
                      }
                      onBlur={(e) => {
                        const updatedValue = (paramState.value as number[]).map(
                          (itemValue, itemIndex) => {
                            if (itemIndex === index) {
                              return validateParameterValue(
                                itemParam,
                                e.target.value,
                              );
                            }
                            return itemValue;
                          },
                        );
                        handleValueCommit(updatedValue as Parameter['value']);
                      }}
                    />
                    <span className="text-adam-neutral-300 w-6 text-left text-xs">
                      {isMeasurementParameter(paramState) ? 'mm' : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }
  }
  if (paramState.type === 'boolean[]') {
    if (Array.isArray(paramState.value)) {
      return (
        <div className="grid w-full grid-cols-[80px_1fr] items-start gap-3">
          <Label
            className="text-adam-neutral-300 overflow-hidden pt-2 text-xs font-normal text-ellipsis"
            htmlFor={paramState.name}
          >
            {paramState.displayName}
          </Label>
          <div className="flex w-full flex-col gap-2">
            {paramState.value.map((value, index) => (
              <Switch
                key={index}
                id={`${paramState.name}-${index}`}
                name={paramState.name}
                checked={Boolean(value)}
                onCheckedChange={(checked) =>
                  handleValueCommit(
                    (paramState.value as boolean[]).map(
                      (itemValue, itemIndex) =>
                        itemIndex === index ? checked : itemValue,
                    ),
                  )
                }
              />
            ))}
          </div>
        </div>
      );
    }
  }
}
