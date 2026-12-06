'use client';

import {
  createContext,
  useContext,
  useState,
  type HTMLAttributes,
  type ButtonHTMLAttributes,
} from 'react';

type TabsContextValue = { value: string; setValue: (v: string) => void };

const TabsContext = createContext<TabsContextValue>({
  value: '',
  setValue: () => {},
});

interface TabsProps extends HTMLAttributes<HTMLDivElement> {
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
}

export function Tabs({
  defaultValue = '',
  value,
  onValueChange,
  children,
  className,
  ...props
}: TabsProps) {
  const [internal, setInternal] = useState(defaultValue);
  const current = value ?? internal;
  const setCurrent = onValueChange ?? setInternal;

  return (
    <TabsContext.Provider value={{ value: current, setValue: setCurrent }}>
      <div className={className} {...props}>
        {children}
      </div>
    </TabsContext.Provider>
  );
}

export function TabsList({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      role="tablist"
      className={`flex rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-1 ${className ?? ''}`}
      {...props}
    />
  );
}

interface TabsTriggerProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  value: string;
}

export function TabsTrigger({ value, className, children, ...props }: TabsTriggerProps) {
  const ctx = useContext(TabsContext);
  const active = ctx.value === value;

  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={() => ctx.setValue(value)}
      className={`flex-1 rounded-lg px-3.5 py-2 text-[12.5px] font-medium transition ${
        active
          ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light),0_1px_2px_rgba(0,0,0,0.18)]'
          : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
      } ${className ?? ''}`}
      {...props}
    >
      {children}
    </button>
  );
}

interface TabsContentProps extends HTMLAttributes<HTMLDivElement> {
  value: string;
}

export function TabsContent({ value, className, ...props }: TabsContentProps) {
  const ctx = useContext(TabsContext);
  if (ctx.value !== value) return null;
  return <div role="tabpanel" className={className} {...props} />;
}
