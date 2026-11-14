"use client";

import type { ReactNode } from "react";

import { Input } from "@/components/ui/input";
import { ROLE_LABELS, type AccountFormFields } from "@/features/accounts/account-helpers";
import type { AccessRole } from "@/types/api";

const ROLES: AccessRole[] = ["developer", "admin"];

// Name, email and role, shared by the new-account and edit forms.
export function AccountFields({
  disabled,
  fields,
  idPrefix,
  onChange,
  roleLockedReason = null,
}: {
  disabled: boolean;
  fields: AccountFormFields;
  idPrefix: string;
  onChange: (fields: AccountFormFields) => void;
  roleLockedReason?: string | null;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem]">
      <Field htmlFor={`${idPrefix}-name`} label="Name">
        <Input
          autoComplete="off"
          disabled={disabled}
          id={`${idPrefix}-name`}
          maxLength={80}
          onChange={(event) => onChange({ ...fields, name: event.target.value })}
          required
          value={fields.name}
        />
      </Field>
      <Field htmlFor={`${idPrefix}-email`} label="Email (optional)">
        <Input
          autoComplete="off"
          disabled={disabled}
          id={`${idPrefix}-email`}
          maxLength={254}
          onChange={(event) => onChange({ ...fields, email: event.target.value })}
          type="email"
          value={fields.email}
        />
      </Field>
      <Field htmlFor={`${idPrefix}-role`} hint={roleLockedReason} label="Role">
        <select
          className="h-10 w-full rounded-lg border border-input bg-card px-3.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:bg-muted/50 disabled:opacity-60"
          disabled={disabled || roleLockedReason !== null}
          id={`${idPrefix}-role`}
          onChange={(event) => onChange({ ...fields, role: event.currentTarget.value as AccessRole })}
          value={fields.role}
        >
          {ROLES.map((role) => (
            <option key={role} value={role}>
              {ROLE_LABELS[role]}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

function Field({
  children,
  hint,
  htmlFor,
  label,
}: {
  children: ReactNode;
  hint?: string | null;
  htmlFor: string;
  label: string;
}) {
  return (
    <div className="grid content-start gap-1.5">
      <label className="text-xs font-medium" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
