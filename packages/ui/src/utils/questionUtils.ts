import type { QuestionOption, ToolCall, UserQuestion } from '../types';

export interface NormalizedQuestionOption {
    label: string;
    value: string;
    description?: string;
}

export interface NormalizedQuestion {
    question: string;
    header?: string;
    multiSelect: boolean;
    options: NormalizedQuestionOption[];
}

export function normalizeQuestionOption(option: string | QuestionOption): NormalizedQuestionOption {
    if (typeof option === 'string') {
        return { label: option, value: option };
    }

    return {
        label: option.label,
        value: option.value ?? option.label,
        description: option.description,
    };
}

export function normalizeQuestion(question: UserQuestion): NormalizedQuestion | null {
    const text = question.question.trim();
    if (!text) return null;
    const options = Array.isArray(question.options)
        ? question.options.map(normalizeQuestionOption).filter((option) => option.label.trim())
        : [];

    return {
        question: text,
        header: question.header,
        multiSelect: question.multiSelect === true,
        options,
    };
}

/**
 * The AskUserQuestion payload as it reaches the UI. Both `ToolCall.confirmationData`
 * and `PendingApproval` carry these fields, so the normalizer works on either.
 */
export interface QuestionSource {
    questions?: UserQuestion[];
    question?: string;
    questionOptions?: Array<string | QuestionOption>;
}

export function normalizeQuestionSource(source: QuestionSource | undefined): NormalizedQuestion[] {
    const structuredQuestions = source?.questions;
    if (Array.isArray(structuredQuestions) && structuredQuestions.length > 0) {
        return structuredQuestions.map(normalizeQuestion).filter((question): question is NormalizedQuestion => question !== null);
    }

    const fallbackQuestion = source?.question?.trim();
    if (!fallbackQuestion) return [];
    const rawOptions = source?.questionOptions;

    return [{
        question: fallbackQuestion,
        multiSelect: false,
        options: Array.isArray(rawOptions)
            ? rawOptions.map(normalizeQuestionOption).filter((option) => option.label.trim())
            : [],
    }];
}

export function getNormalizedQuestions(toolCall: ToolCall): NormalizedQuestion[] {
    return normalizeQuestionSource(toolCall.confirmationData);
}

/**
 * A single free-text question is answered in the composer's answer strip.
 * Multiple questions and questions with options use the question card.
 */
export function isComposerAnsweredQuestionSet(questions: NormalizedQuestion[]): boolean {
    // 多道自由文本题复用问题卡逐题采集，避免 Composer 仅提交首题的一段文本。
    return questions.length === 1 && questions[0].options.length === 0;
}

export function shouldAnswerQuestionInComposer(toolCall: ToolCall): boolean {
    if (toolCall.confirmationType !== 'user_question') return false;
    return isComposerAnsweredQuestionSet(getNormalizedQuestions(toolCall));
}
