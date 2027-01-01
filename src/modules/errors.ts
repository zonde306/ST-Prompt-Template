export const PROMPT_TEMPLATE_ERROR_EVENT = 'st_prompt_template_error';

export interface PromptTemplateErrorContext {
    phase: string;
    where?: string;
    meta?: Record<string, unknown>;
}

export interface PromptTemplateErrorDetail {
    source: 'ST-Prompt-Template';
    timestamp: number;
    phase: string;
    where?: string;
    message: string;
    name: string;
    stack?: string;
    meta?: Record<string, unknown>;
    error: unknown;
}

export type PromptTemplateErrorListener = (detail: PromptTemplateErrorDetail) => void;

const listeners = new Set<PromptTemplateErrorListener>();
const reportedErrors = new WeakSet<object>();

function describeError(error: unknown): { message: string; name: string; stack?: string } {
    if (error instanceof Error) {
        return {
            message: error.message,
            name: error.name || 'Error',
            ...(typeof error.stack === 'string' ? { stack: error.stack } : {}),
        };
    }
    if (error && typeof error === 'object') {
        const record = error as { message?: unknown; name?: unknown; stack?: unknown };
        return {
            message: typeof record.message === 'string' ? record.message : String(error),
            name: typeof record.name === 'string' ? record.name : 'Error',
            ...(typeof record.stack === 'string' ? { stack: record.stack } : {}),
        };
    }
    return { message: String(error), name: 'Error' };
}

/**
 * Register a listener that receives every error reported by ST-Prompt-Template.
 * Window listeners for `PROMPT_TEMPLATE_ERROR_EVENT` receive the same detail and
 * do not depend on extension load order.
 */
export function onError(listener: PromptTemplateErrorListener): () => void {
    if (typeof listener !== 'function') {
        return () => {};
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function clearErrorListeners(): void {
    listeners.clear();
}

/**
 * Report a caught template error without breaking the caller's normal control flow.
 * Repeated reports of the same Error instance are ignored so rethrow chains only count once.
 */
export function reportPromptTemplateError(error: unknown, context: PromptTemplateErrorContext): void {
    if (error && typeof error === 'object') {
        if (reportedErrors.has(error)) {
            return;
        }
        reportedErrors.add(error);
    }

    const described = describeError(error);
    const detail: PromptTemplateErrorDetail = {
        source: 'ST-Prompt-Template',
        timestamp: Date.now(),
        phase: context.phase,
        ...(context.where ? { where: context.where } : {}),
        ...described,
        ...(context.meta && Object.keys(context.meta).length > 0 ? { meta: context.meta } : {}),
        error,
    };

    for (const listener of listeners) {
        try {
            listener(detail);
        } catch (listenerError) {
            console.error('[Prompt Template] Error listener failed:', listenerError);
        }
    }

    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        try {
            window.dispatchEvent(new CustomEvent(PROMPT_TEMPLATE_ERROR_EVENT, { detail }));
        } catch (dispatchError) {
            console.error('[Prompt Template] Failed to dispatch error event:', dispatchError);
        }
    }
}
