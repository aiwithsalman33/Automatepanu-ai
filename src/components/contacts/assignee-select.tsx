'use client';

import { useEffect, useState } from 'react';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { createClient } from '@/lib/data/client';

export interface AssignableMember {
  userId: string;
  name: string | null;
}

const NONE = '__none__';

/** Owners, admins and agents of the signed-in user's workspace (RLS scopes the read). */
export function useAssignableMembers(): AssignableMember[] {
  const [members, setMembers] = useState<AssignableMember[]>([]);
  useEffect(() => {
    let cancelled = false;
    createClient()
      .from('profiles')
      .select('user_id, full_name, email, account_role')
      .then(({ data }) => {
        if (cancelled) return;
        const rows = (data ?? []) as { user_id: string; full_name: string | null; email: string | null; account_role: string }[];
        setMembers(
          rows
            .filter((m) => m.account_role !== 'viewer')
            .map((m) => ({ userId: m.user_id, name: m.full_name || m.email }))
            .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
        );
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return members;
}

/**
 * Pick a teammate (or nobody). `value` null = unassigned. With
 * `placeholder`, the trigger always shows that text (a bulk action).
 */
export function AssigneeSelect({
  value,
  onChange,
  members,
  label,
  unassignedLabel,
  placeholder,
  disabled,
  className,
}: {
  value: string | null;
  onChange: (userId: string | null) => void;
  members: AssignableMember[];
  label: string;
  unassignedLabel: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}) {
  const current = value ? (members.find((m) => m.userId === value)?.name ?? '—') : unassignedLabel;
  return (
    <Select
      value={placeholder ? '' : (value ?? NONE)}
      onValueChange={(v) => v && onChange(v === NONE ? null : String(v))}
      disabled={disabled}
    >
      <SelectTrigger className={className} aria-label={label}>
        <SelectValue>{placeholder ?? current}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{unassignedLabel}</SelectItem>
        {members.map((m) => (
          <SelectItem key={m.userId} value={m.userId}>
            {m.name ?? m.userId}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
