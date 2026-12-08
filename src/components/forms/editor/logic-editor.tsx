'use client'

import { useTranslations } from 'next-intl'
import { Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { inputClass } from '@/components/forms/public/form-fields'
import { cn } from '@/lib/utils'
import { jumpTargets, sectionOf } from '@/lib/forms/builder-ops'
import {
  answerFields,
  isChoiceType,
  LOGIC_OPS,
  SUBMIT_TARGET,
  type FormField,
  type FormSchema,
  type LogicAction,
  type LogicOp,
  type LogicRule,
} from '@/lib/forms/schema'

const selectClass = cn(inputClass, 'h-9 py-1.5 text-sm')
const NO_VALUE_OPS: LogicOp[] = ['is_empty', 'is_not_empty']

/**
 * Rules on one question: "when <this answer> <is> <value>, then
 * show / hide <question> or go to <section>". The rule reads this
 * question's answer; show/hide targets other questions, jumps target
 * later sections (or the end of the form).
 */
export function LogicEditor({
  field,
  schema,
  onChange,
  disabled,
}: {
  field: FormField
  schema: FormSchema
  onChange: (logic: LogicRule[] | undefined) => void
  disabled?: boolean
}) {
  const t = useTranslations('Forms.editor.logic')
  const rules = field.logic ?? []
  const section = sectionOf(schema, field.id)
  const others = answerFields(schema).filter((f) => f.id !== field.id && f.type !== 'hidden')
  const jumps = section ? jumpTargets(schema, section.id) : []
  const sectionIndex = new Map(schema.sections.map((s, i) => [s.id, i]))

  const set = (i: number, rule: LogicRule) => onChange(rules.map((r, j) => (j === i ? rule : r)))
  const remove = (i: number) => {
    const next = rules.filter((_, j) => j !== i)
    onChange(next.length ? next : undefined)
  }
  const add = () => {
    const firstTarget = others[0]?.id
    const rule: LogicRule = firstTarget
      ? { when: { fieldId: field.id, op: isChoiceType(field.type) ? 'equals' : 'is_not_empty', value: field.options?.[0]?.id }, then: 'show', target: firstTarget }
      : { when: { fieldId: field.id, op: 'is_not_empty' }, then: 'go_to_section', target: jumps[0]?.id ?? SUBMIT_TARGET }
    if (rule.when.value === undefined) delete rule.when.value
    onChange([...rules, rule])
  }

  const ops: LogicOp[] = isChoiceType(field.type)
    ? field.type === 'checkboxes'
      ? ['contains', 'is_empty', 'is_not_empty']
      : ['equals', 'not_equals', 'is_empty', 'is_not_empty']
    : field.type === 'number' || field.type === 'linear_scale' || field.type === 'rating'
      ? ['equals', 'not_equals', 'gt', 'lt', 'is_empty', 'is_not_empty']
      : (LOGIC_OPS.filter((o) => o !== 'gt' && o !== 'lt') as LogicOp[])

  return (
    <div className="space-y-2">
      {rules.map((rule, i) => (
        <div key={i} className="grid gap-2 rounded-lg border border-border p-2.5 sm:grid-cols-[auto_1fr_1fr] sm:items-center">
          <span className="text-xs font-medium text-muted-foreground">{t('when')}</span>
          <select
            className={selectClass}
            aria-label={t('operator')}
            value={rule.when.op}
            disabled={disabled}
            onChange={(e) => {
              const op = e.target.value as LogicOp
              const when = { ...rule.when, op }
              if (NO_VALUE_OPS.includes(op)) delete when.value
              else if (when.value === undefined) when.value = field.options?.[0]?.id ?? ''
              set(i, { ...rule, when })
            }}
          >
            {ops.map((op) => (
              <option key={op} value={op}>
                {t(`ops.${op}`)}
              </option>
            ))}
          </select>
          {NO_VALUE_OPS.includes(rule.when.op) ? (
            <span />
          ) : isChoiceType(field.type) ? (
            <select
              className={selectClass}
              aria-label={t('value')}
              value={String(rule.when.value ?? '')}
              disabled={disabled}
              onChange={(e) => set(i, { ...rule, when: { ...rule.when, value: e.target.value } })}
            >
              {(field.options ?? []).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label || t('untitledOption')}
                </option>
              ))}
            </select>
          ) : (
            <input
              className={selectClass}
              aria-label={t('value')}
              value={String(rule.when.value ?? '')}
              disabled={disabled}
              maxLength={200}
              onChange={(e) => {
                const raw = e.target.value
                const numeric = field.type === 'number' || field.type === 'linear_scale' || field.type === 'rating'
                set(i, { ...rule, when: { ...rule.when, value: numeric && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw } })
              }}
            />
          )}
          <span className="text-xs font-medium text-muted-foreground">{t('then')}</span>
          <select
            className={selectClass}
            aria-label={t('action')}
            value={rule.then}
            disabled={disabled}
            onChange={(e) => {
              const then = e.target.value as LogicAction
              const target = then === 'go_to_section' ? (jumps[0]?.id ?? SUBMIT_TARGET) : (others[0]?.id ?? '')
              if (!target) return
              set(i, { ...rule, then, target })
            }}
          >
            <option value="show" disabled={!others.length}>
              {t('actions.show')}
            </option>
            <option value="hide" disabled={!others.length}>
              {t('actions.hide')}
            </option>
            <option value="go_to_section">{t('actions.go_to_section')}</option>
          </select>
          <div className="flex items-center gap-2">
            <select
              className={selectClass}
              aria-label={t('target')}
              value={rule.target}
              disabled={disabled}
              onChange={(e) => set(i, { ...rule, target: e.target.value })}
            >
              {rule.then === 'go_to_section'
                ? jumps.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.id === SUBMIT_TARGET
                        ? t('submit')
                        : t('section', { number: (sectionIndex.get(j.id) ?? 0) + 1, title: schema.sections[j.index]?.title || '' })}
                    </option>
                  ))
                : others.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label || t('untitledQuestion')}
                    </option>
                  ))}
            </select>
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => remove(i)} disabled={disabled} aria-label={t('remove')}>
              <Trash2 aria-hidden />
            </Button>
          </div>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" onClick={add} disabled={disabled || rules.length >= 20}>
        <Plus aria-hidden /> {t('add')}
      </Button>
    </div>
  )
}
