'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Bot, Loader2, RotateCcw, SendHorizontal, UserRound } from 'lucide-react';

import { cn } from '@/lib/utils';

interface Turn {
  role: 'user' | 'assistant';
  content: string;
  /** assistant-only: the agent would hand the chat to a person here. */
  handoff?: boolean;
}

/**
 * Live test chat in a phone frame, beside the agent form. You write as
 * the customer; the reply comes from /api/ai/playground, which runs the
 * same path as WhatsApp auto-replies (knowledge base, instructions,
 * hand-off) on the saved settings. Nothing is sent to WhatsApp or saved.
 *
 * `ready` is false when no model is connected (or the viewer can't test);
 * `stale` says the form has unsaved changes the test won't see yet.
 */
export function AgentTestPhone({
  agentName,
  ready,
  stale,
  blockedReason,
}: {
  agentName: string;
  ready: boolean;
  stale: boolean;
  blockedReason?: string;
}) {
  const t = useTranslations('Agents.phone');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [turns, sending]);

  const send = async () => {
    const text = input.trim();
    if (!text || sending || !ready) return;
    const next: Turn[] = [...turns, { role: 'user', content: text }];
    setTurns(next);
    setInput('');
    setSending(true);
    try {
      const res = await fetch('/api/ai/playground', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: next.map((m) => ({ role: m.role, content: m.content })) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.code === 'ai_not_configured' ? t('notConfigured') : (data.error ?? t('noReply')));
        // Roll the unsent turn back so the transcript stays clean.
        setTurns(turns);
        setInput(text);
        return;
      }
      setTurns([
        ...next,
        {
          role: 'assistant',
          content: typeof data.reply === 'string' ? data.reply.trim() : '',
          handoff: Boolean(data.handoff),
        },
      ]);
    } catch {
      toast.error(t('unreachable'));
      setTurns(turns);
      setInput(text);
    } finally {
      setSending(false);
    }
  };

  const name = agentName.trim() || t('defaultName');

  return (
    <section aria-labelledby="agent-phone-title" className="flex flex-col items-center gap-3">
      <p
        id="agent-phone-title"
        className="text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase"
      >
        {t('title')}
      </p>

      {/* Device */}
      <div className="w-full max-w-[320px] rounded-[2.6rem] bg-zinc-900 p-2.5 shadow-[0_24px_48px_-16px_rgb(24_24_27/0.35)] ring-1 ring-zinc-800">
        <div className="relative flex h-[560px] flex-col overflow-hidden rounded-[2.1rem] bg-card-2">
          {/* Notch */}
          <div className="absolute top-2 left-1/2 z-10 h-5 w-24 -translate-x-1/2 rounded-full bg-zinc-900" aria-hidden />

          {/* Chat header */}
          <div className="flex items-center gap-2.5 bg-primary px-4 pt-9 pb-3 text-primary-foreground">
            <span className="flex size-8 items-center justify-center rounded-full bg-white/20" aria-hidden>
              <Bot className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm leading-tight font-semibold">{name}</p>
              <p className="text-[11px] leading-tight text-primary-foreground/75">
                {sending ? t('typing') : ready ? t('online') : t('offline')}
              </p>
            </div>
          </div>

          {/* Transcript */}
          <div
            ref={scrollRef}
            className="chat-wallpaper flex-1 space-y-2 overflow-y-auto px-3 py-3"
            aria-live="polite"
          >
            <p className="mx-auto w-fit rounded-md bg-white/80 px-2 py-0.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase shadow-sm">
              {t('today')}
            </p>

            {turns.length === 0 ? (
              <div className="flex h-[80%] flex-col items-center justify-center gap-2 px-6 text-center">
                <span className="flex size-10 items-center justify-center rounded-full bg-white text-primary shadow-sm" aria-hidden>
                  <Bot className="size-5" />
                </span>
                <p className="text-xs text-muted-foreground">
                  {ready ? t('emptyReady') : (blockedReason ?? t('emptyBlocked'))}
                </p>
              </div>
            ) : null}

            {turns.map((turn, i) => (
              <div key={i} className={cn('flex', turn.role === 'user' ? 'justify-end' : 'justify-start')}>
                <div
                  className={cn(
                    'max-w-[85%] rounded-2xl px-3 py-2 text-[13px] leading-snug shadow-sm',
                    turn.role === 'user'
                      ? 'rounded-br-md bg-primary-soft-2 text-foreground'
                      : 'rounded-bl-md bg-white text-foreground',
                  )}
                >
                  {turn.content ? <p className="whitespace-pre-wrap">{turn.content}</p> : null}
                  {turn.role === 'assistant' && turn.handoff ? (
                    <p
                      className={cn(
                        'flex items-center gap-1 text-[11px] font-medium text-amber-700',
                        turn.content && 'mt-1.5 border-t border-border pt-1.5',
                      )}
                    >
                      <UserRound className="size-3" aria-hidden />
                      {t('handoff')}
                    </p>
                  ) : null}
                </div>
              </div>
            ))}

            {sending ? (
              <div className="flex justify-start">
                <span className="inline-flex items-center gap-1 rounded-2xl rounded-bl-md bg-white px-3 py-2.5 shadow-sm" aria-label={t('typing')}>
                  <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60 [animation-delay:-0.2s]" />
                  <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60 [animation-delay:-0.1s]" />
                  <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60" />
                </span>
              </div>
            ) : null}
          </div>

          {/* Composer */}
          <form
            className="flex items-center gap-2 bg-card-2 px-2.5 pt-1 pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={ready ? t('placeholder') : t('placeholderBlocked')}
              disabled={!ready || sending}
              aria-label={t('placeholder')}
              className="h-9 min-w-0 flex-1 rounded-full bg-white px-3.5 text-[13px] text-foreground shadow-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70"
            />
            <button
              type="submit"
              disabled={!ready || sending || !input.trim()}
              aria-label={t('send')}
              className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm transition-colors hover:bg-primary-hover disabled:opacity-50"
            >
              {sending ? <Loader2 className="size-4 animate-spin" /> : <SendHorizontal className="size-4" />}
            </button>
          </form>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setTurns([])}
        disabled={turns.length === 0 || sending}
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
      >
        <RotateCcw className="size-3.5" aria-hidden /> {t('reset')}
      </button>
      {stale ? (
        <p className="max-w-[300px] rounded-lg bg-amber-50 px-3 py-2 text-center text-xs text-amber-800 ring-1 ring-amber-100 ring-inset">
          {t('stale')}
        </p>
      ) : null}
      <p className="max-w-[300px] text-center text-xs text-muted-foreground">{t('note')}</p>
    </section>
  );
}
