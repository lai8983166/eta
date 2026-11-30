/**
 * What a person can decide from a chat, and how a button press reaches eta.
 *
 * A decision is not stored here. The two things eta asks a person are already rows with an
 * action behind them, and a button calls that same action:
 *
 * - A **task draft** is a `task_draft` row of a conversation; the client UI confirms or discards
 *   it with `tasks.confirmDraft` / `tasks.discardDraft`, and so does the button (`board`).
 * - An **agent's question** is an inbox interaction; the client UI answers it with
 *   `inbox.answer`, and so does the button (`answer`). Only a single choice among a few options
 *   fits buttons; any other question is shown, with the words to answer it in eta.
 *
 * - A **Captain proposal** (a routine, a group or an agent) is a pending Captain operation made in a
 *   conversation; the card confirms or rejects it with `captain.decideOperation`, and so does the
 *   button (`proposals`).
 *
 * A button carries what finds its row again, so a press needs no state kept here and still works
 * after a restart: `d:<draft id>:y|n`, `o:<hash of the operation id>:y|n`,
 * `q:<hash of the interaction id>:<option number>|x` (Telegram allows 64 bytes). A press is only
 * taken for the conversation its channel writes into.
 * Where there are no buttons, a task draft or a proposal is decided by typing `/accept <code>` or
 * `/discard <code>`; the code is the start of the hash of its id, short enough to type and as long as
 * it takes to differ from every other waiting draft and proposal of the conversation, so it names that
 * one and no other. A
 * question is answered there by `/answer [code] <answer>`, with a code made the same way from the
 * hash of the question's id; both ways end in the same `answer`.
 */
import type {
  CaptainOperationView,
  ChannelLanguage,
  InboxResponse,
  InteractionView,
  MessageView,
} from "@eta/client-contracts";
import type { ChannelButton } from "./adapter";
import type { PhraseKey } from "./phrases";
import { createHash } from "node:crypto";
import { phrase } from "./phrases";

/** Text a person reads, with the buttons under it. */
export interface Prompt {
  text: string;
  buttons: ChannelButton[][];
}

/**
 * A prompt not yet in a language: each channel it is offered to says it in its own. `buttons`
 * false (a platform with none) gives words only, ending with where to decide it. `typed` true (a
 * platform whose people answer with `/answer`) makes a question say how to answer it that way; a
 * question that does not fit buttons says to answer it in eta, as before, when it is not.
 */
export type PromptIn = (
  language: ChannelLanguage,
  buttons?: boolean,
  typed?: boolean,
) => Prompt;

export interface ChannelDecisions {
  draftPrompt: (draft: MessageView) => PromptIn;
  /** What Captain proposed: its type, its name and the main facts, offered for a decision. */
  proposalPrompt: (operation: CaptainOperationView) => PromptIn;
  questionPrompt: (question: InteractionView) => PromptIn;
  /** What is waiting for a decision in a conversation, oldest first. */
  pending: (conversationId: string) => PromptIn[];
  /**
   * `/accept` or `/discard` typed in the channel of `conversationId`, for a platform with no buttons:
   * what to tell the person. `code` starts the code of a waiting draft or Captain proposal; with
   * none, the one that waits is meant, and several are listed with their codes and left alone, as is
   * a code more than one starts. An error says why not, as for a press.
   */
  decideByCode: (
    action: "accept" | "discard",
    code: string,
    conversationId: string,
    language: ChannelLanguage,
  ) => Promise<string>;
  /**
   * `/answer` typed in the channel of `conversationId`, for a platform with no buttons: `args` is
   * what follows the command, `[code] <answer>`. The first word is a code when it starts a waiting
   * question's code (at least four characters); otherwise all of it is the answer, and the one
   * question that waits is meant. With several waiting and no code, or a code more than one starts,
   * they are listed with their codes and none is answered. What to tell the person.
   */
  answerByCode: (
    args: string,
    conversationId: string,
    language: ChannelLanguage,
  ) => Promise<string>;
  /** A button press in the channel of `conversationId`: what to tell the person, in `language`, or an error that says why not. */
  decide: (
    data: string,
    conversationId: string,
    language: ChannelLanguage,
  ) => Promise<string>;
}

export interface ChannelDecisionDeps {
  /** The board's own confirm and discard, as the client calls them. */
  board: {
    confirmDraft: (input: { conversationId: string; messageId: string }) => {
      task: { number: number; title: string };
    };
    discardDraft: (input: {
      conversationId: string;
      messageId: string;
    }) => unknown;
  };
  timeline: {
    get: (id: string) => MessageView | undefined;
    pendingDraftsBefore: (cutoff: number) => MessageView[];
  };
  inbox: { list: () => InteractionView[] };
  /** Captain's proposals, and the decision the card makes. */
  proposals: {
    /** The ones made in a conversation that wait for a decision, oldest first. */
    pending: (conversationId: string) => CaptainOperationView[];
    decide: (
      operationId: string,
      decision: "approve" | "reject",
    ) => Promise<CaptainOperationView>;
  };
  /** An agent's name, for the members of a proposed group. */
  agentName: (agentId: string) => string | undefined;
  /** The inbox's own answer, as the client calls it. */
  answer: (
    interactionId: string,
    response: InboxResponse,
  ) => Promise<{ answered: boolean }>;
}

/** A Telegram message holds 4096 characters; the rest of it is the prompt's own words. */
const MAX_DESCRIPTION = 2_500;
const MAX_QUESTION = 2_500;
const MAX_LABEL = 60;
/** A proposal's brief or goal on the card: the start of it, not a page. */
const MAX_DETAIL = 300;
/** An option as a line of words: nothing here is a button, so more room than a label has. */
const MAX_OPTION_LINE = 120;
/** More options than this are not buttons: a wall of them is no easier than the app. */
const MAX_OPTIONS = 12;

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

const hashOf = (interactionId: string): string =>
  createHash("sha256").update(interactionId).digest("hex").slice(0, 16);

/** The fewest characters of a draft's code: short enough to type, long enough that a slip rarely names another draft. */
const MIN_CODE = 4;

/** A draft or a proposal that waits for a decision, as `/accept` and `/discard` see them. */
type Waiting =
  | { kind: "draft"; id: string; draft: MessageView }
  | { kind: "proposal"; id: string; operation: CaptainOperationView };

/** What a proposal's operation kind is called to a person. */
const PROPOSAL_KINDS: Record<string, PhraseKey> = {
  create_routine: "proposalKindRoutine",
  create_group: "proposalKindGroup",
  create_agent: "proposalKindAgent",
};

export function createDecisions(deps: ChannelDecisionDeps): ChannelDecisions {
  const waitingDrafts = (conversationId: string): MessageView[] =>
    deps.timeline
      .pendingDraftsBefore(Number.MAX_SAFE_INTEGER)
      .filter((draft) => draft.conversationId === conversationId);

  /** The start of `hash`, as short as no hash of `others` starts the same (and not under `MIN_CODE`). */
  const shortest = (hash: string, others: string[]): string => {
    let length = MIN_CODE;
    while (
      length < hash.length &&
      others.some((other) => other.startsWith(hash.slice(0, length)))
    )
      length += 1;
    return hash.slice(0, length);
  };

  /** What waits for a decision in a conversation: its task drafts, then what Captain proposed there. */
  const waiting = (conversationId: string): Waiting[] => [
    ...waitingDrafts(conversationId).map(
      (draft): Waiting => ({ kind: "draft", id: draft.id, draft }),
    ),
    ...deps.proposals.pending(conversationId).map(
      (operation): Waiting => ({
        kind: "proposal",
        id: operation.id,
        operation,
      }),
    ),
  ];

  /**
   * What a person types to name a draft or a proposal where there are no buttons: the start of the
   * hash of its id, as short as no other waiting draft or proposal of its conversation starts the
   * same. It is its own, not its place in a list, so what was said about it earlier still names it
   * after another is decided.
   */
  const codeOf = (id: string, conversationId: string): string =>
    shortest(
      hashOf(id),
      waiting(conversationId)
        .filter((other) => other.id !== id)
        .map((other) => hashOf(other.id)),
    );

  /** What a kind of proposal is, in a few words. */
  const kindOf = (language: ChannelLanguage, operation: CaptainOperationView) =>
    phrase(language, PROPOSAL_KINDS[operation.kind] ?? "proposalKindOther");

  /** The facts of a proposal worth a decision, from what is stored; one that is missing is left out. */
  const detailsOf = (
    language: ChannelLanguage,
    operation: CaptainOperationView,
  ): string[] => {
    const stored = operation.payload;
    const text = (value: unknown, max = Infinity): string | undefined =>
      typeof value === "string" && value.trim() !== ""
        ? clip(value.trim(), max)
        : undefined;
    const line = (key: PhraseKey, value: string | undefined): string[] =>
      value === undefined ? [] : [phrase(language, key, { value })];
    switch (operation.kind) {
      case "create_routine":
        return [
          ...line("detailSchedule", text(stored.scheduleText)),
          ...line("detailTimezone", text(stored.timezone)),
          ...line("detailBrief", text(stored.brief, MAX_DETAIL)),
        ];
      case "create_group": {
        const members = Array.isArray(stored.memberIds)
          ? stored.memberIds
              .filter((id): id is string => typeof id === "string")
              .map((id) => deps.agentName(id) ?? id)
          : [];
        return [
          ...line("detailMembers", members.join(", ") || undefined),
          ...line("detailGoal", text(stored.goal, MAX_DETAIL)),
          ...line("detailProject", text(stored.projectName)),
        ];
      }
      case "create_agent":
        return [
          ...line("detailRuntime", text(stored.runtime)),
          ...line("detailModel", text(stored.model)),
        ];
      default:
        return [];
    }
  };

  /** What a person is told when a proposal was decided: what was made, the reason it was not, or that it was turned down. */
  const settled = (
    language: ChannelLanguage,
    operation: CaptainOperationView,
  ): string => {
    const name = String(operation.payload.name ?? "");
    if (operation.status === "applied")
      return phrase(language, "proposalCreated", {
        kind: kindOf(language, operation),
        name,
      });
    if (operation.status === "rejected")
      return phrase(language, "proposalRejected");
    return phrase(language, "proposalFailed", {
      error: operation.error ?? "unknown error",
    });
  };

  const pendingQuestions = (): InteractionView[] =>
    deps.inbox.list().filter((question) => question.status === "pending");

  /** The same for a question: its code among the questions waiting in its conversation. */
  const questionCodeOf = (question: InteractionView): string =>
    shortest(
      hashOf(question.id),
      pendingQuestions()
        .filter(
          (other) =>
            other.id !== question.id &&
            other.conversationId === question.conversationId,
        )
        .map((other) => hashOf(other.id)),
    );

  /** The options as numbered lines, every one of them, with a word when one was cut short. */
  const optionLines = (
    language: ChannelLanguage,
    question: InteractionView,
  ): string[] => {
    const lines = question.options.map(
      (option, index) => `${index + 1}. ${clip(option, MAX_OPTION_LINE)}`,
    );
    return question.options.some((option) => option.length > MAX_OPTION_LINE)
      ? [...lines, phrase(language, "questionClipped")]
      : lines;
  };

  /** How to answer a question with `/answer`: for the kind of question it is. */
  const howToAnswer = (
    language: ChannelLanguage,
    question: InteractionView,
  ): string =>
    phrase(
      language,
      question.options.length === 0
        ? "answerFree"
        : question.multi
          ? "answerMulti"
          : "answerSingle",
      { code: questionCodeOf(question) },
    );

  const draftPrompt =
    (draft: MessageView): PromptIn =>
    (language, buttons = true) => ({
      text: [
        phrase(language, "draftHeading"),
        "",
        String(draft.data.title ?? ""),
        "",
        clip(String(draft.data.description ?? ""), MAX_DESCRIPTION),
        "",
        buttons
          ? phrase(language, "draftOpen")
          : phrase(language, "draftDecideByCommand", {
              code: codeOf(draft.id, draft.conversationId),
            }),
      ].join("\n"),
      buttons: buttons
        ? [
            [
              { label: phrase(language, "accept"), data: `d:${draft.id}:y` },
              {
                label: phrase(language, "discard"),
                data: `d:${draft.id}:n`,
              },
            ],
          ]
        : [],
    });

  const proposalPrompt =
    (operation: CaptainOperationView): PromptIn =>
    (language, buttons = true) => ({
      text: [
        phrase(language, "proposalHeading", {
          kind: kindOf(language, operation),
        }),
        "",
        clip(String(operation.payload.name ?? ""), MAX_LABEL * 2),
        ...detailsOf(language, operation),
        "",
        buttons
          ? phrase(language, "proposalOpen")
          : phrase(language, "proposalDecideByCommand", {
              code: codeOf(
                operation.id,
                String(operation.payload.originConversationId ?? ""),
              ),
            }),
      ].join("\n"),
      buttons: buttons
        ? [
            [
              {
                label: phrase(language, "proposalCreate"),
                data: `o:${hashOf(operation.id)}:y`,
              },
              {
                label: phrase(language, "proposalReject"),
                data: `o:${hashOf(operation.id)}:n`,
              },
            ],
          ]
        : [],
    });

  const questionPrompt =
    (question: InteractionView): PromptIn =>
    (language, withButtons = true, typed = false) => {
      const buttons =
        withButtons &&
        !question.multi &&
        question.options.length > 0 &&
        question.options.length <= MAX_OPTIONS;
      const lines = [
        phrase(language, "questionHeading"),
        "",
        clip(question.prompt, MAX_QUESTION),
      ];
      if (question.context !== undefined && question.context !== "")
        lines.push("", clip(question.context, MAX_QUESTION));
      if (!buttons) {
        if (typed)
          lines.push(
            "",
            ...optionLines(language, question),
            ...(question.options.length > 0 ? [""] : []),
            howToAnswer(language, question),
          );
        else lines.push("", phrase(language, "questionOpen"));
      }
      return {
        text: lines.join("\n"),
        buttons: buttons
          ? [
              ...question.options.map((option, index) => [
                {
                  label: clip(option, MAX_LABEL),
                  data: `q:${hashOf(question.id)}:${index}`,
                },
              ]),
              [
                {
                  label: phrase(language, "noAnswer"),
                  data: `q:${hashOf(question.id)}:x`,
                },
              ],
            ]
          : [],
      };
    };

  const waitingQuestions = (conversationId: string): InteractionView[] =>
    pendingQuestions().filter(
      (question) => question.conversationId === conversationId,
    );

  /** The one way an answer reaches the agent, from a button or from `/answer`: what to tell the person. */
  const submit = async (
    question: InteractionView,
    response: InboxResponse,
    language: ChannelLanguage,
  ): Promise<string> => {
    const { answered } = await deps.answer(question.id, response);
    if (!answered) throw new Error(phrase(language, "agentGone"));
    if (response.kind === "none") return phrase(language, "noAnswerGiven");
    return phrase(language, "answered", {
      option:
        response.kind === "selection"
          ? response.selections.join(", ")
          : clip(response.text, MAX_LABEL),
    });
  };

  /** The option a number (from 1) or the text of an option names, ignoring case and outer space. */
  const optionIndex = (
    question: InteractionView,
    token: string,
  ): number | undefined => {
    const wanted = token.trim().toLowerCase();
    if (/^\d+$/.test(wanted)) {
      const number = Number(wanted);
      if (number >= 1 && number <= question.options.length) return number - 1;
    }
    const index = question.options.findIndex(
      (option) => option.trim().toLowerCase() === wanted,
    );
    return index < 0 ? undefined : index;
  };

  /** What a person typed to answer a question, or undefined when it names no option the question has. */
  const responseTo = (
    question: InteractionView,
    answer: string,
  ): InboxResponse | undefined => {
    if (question.options.length === 0)
      return { kind: "freeform", text: answer };
    if (/^(?:x|不回答)$/i.test(answer)) return { kind: "none" };
    const whole = optionIndex(question, answer);
    if (!question.multi)
      return whole === undefined
        ? undefined
        : { kind: "selection", selections: [question.options[whole]!] };
    const parts =
      whole !== undefined
        ? [answer]
        : (/[,，、;；]/.test(answer)
            ? answer.split(/[,，、;；]+/)
            : answer.split(/\s+/)
          ).filter((part) => part.trim() !== "");
    const indexes = parts.map((part) => optionIndex(question, part));
    if (indexes.length === 0 || indexes.includes(undefined)) return undefined;
    return {
      kind: "selection",
      selections: [...new Set(indexes as number[])].map(
        (index) => question.options[index]!,
      ),
    };
  };

  const whichQuestion = (
    questions: InteractionView[],
    language: ChannelLanguage,
  ): string =>
    [
      phrase(language, "questionWhich"),
      ...questions.map(
        (question) =>
          `/answer ${questionCodeOf(question)} - ${clip(question.prompt, MAX_LABEL)}`,
      ),
    ].join("\n");

  const decide: ChannelDecisions["decide"] = async (
    data,
    conversationId,
    language,
  ) => {
    const [kind, key, action] = data.split(":");
    if (kind === "d" && key !== undefined) {
      const draft = deps.timeline.get(key);
      if (draft === undefined || draft.conversationId !== conversationId)
        throw new Error(phrase(language, "draftGone"));
      if (action === "y") {
        const { task } = deps.board.confirmDraft({
          conversationId,
          messageId: key,
        });
        return phrase(language, "accepted", {
          number: task.number,
          title: task.title,
        });
      }
      if (action === "n") {
        deps.board.discardDraft({ conversationId, messageId: key });
        return phrase(language, "discarded");
      }
    }
    if (kind === "o" && key !== undefined) {
      const operation = deps.proposals
        .pending(conversationId)
        .find((candidate) => hashOf(candidate.id) === key);
      if (operation === undefined)
        throw new Error(phrase(language, "proposalGone"));
      if (action === "y" || action === "n")
        return settled(
          language,
          await deps.proposals.decide(
            operation.id,
            action === "y" ? "approve" : "reject",
          ),
        );
    }
    if (kind === "q" && key !== undefined) {
      const question = pendingQuestions().find(
        (candidate) =>
          hashOf(candidate.id) === key &&
          candidate.conversationId === conversationId,
      );
      if (question === undefined)
        throw new Error(phrase(language, "questionGone"));
      const option = question.options[Number(action)];
      const response: InboxResponse | undefined =
        action === "x"
          ? { kind: "none" }
          : option === undefined
            ? undefined
            : { kind: "selection", selections: [option] };
      if (response !== undefined)
        return await submit(question, response, language);
    }
    throw new Error(phrase(language, "buttonUnknown"));
  };

  return {
    draftPrompt,
    proposalPrompt,
    questionPrompt,
    decide,
    decideByCode: async (action, code, conversationId, language) => {
      const items = waiting(conversationId);
      const wanted = code.toLowerCase();
      // Less than the shortest code names nothing: one letter would take whichever draft starts with it.
      if (wanted !== "" && wanted.length < MIN_CODE)
        return phrase(language, "draftGone");
      const named =
        wanted === ""
          ? items
          : items.filter((item) => hashOf(item.id).startsWith(wanted));
      if (named.length === 0)
        return phrase(language, wanted === "" ? "nothingWaiting" : "draftGone");
      if (named.length > 1)
        return [
          phrase(
            language,
            named.every((item) => item.kind === "draft")
              ? "draftWhich"
              : "waitingWhich",
          ),
          ...named.map(
            (item) =>
              `/${action} ${codeOf(item.id, conversationId)} - ${
                item.kind === "draft"
                  ? clip(String(item.draft.data.title ?? ""), MAX_LABEL)
                  : `${kindOf(language, item.operation)}: ${clip(String(item.operation.payload.name ?? ""), MAX_LABEL)}`
              }`,
          ),
        ].join("\n");
      const only = named[0]!;
      const choice = action === "accept" ? "y" : "n";
      return decide(
        only.kind === "draft"
          ? `d:${only.id}:${choice}`
          : `o:${hashOf(only.id)}:${choice}`,
        conversationId,
        language,
      );
    },
    answerByCode: async (args, conversationId, language) => {
      const waiting = waitingQuestions(conversationId);
      const typed = args.trim();
      if (waiting.length === 0)
        return phrase(
          language,
          typed === "" ? "nothingWaiting" : "questionGone",
        );
      const first = /^\S+/.exec(typed)?.[0] ?? "";
      const wanted = first.toLowerCase();
      // Less than the shortest code names nothing, as for a draft.
      const named =
        wanted.length < MIN_CODE
          ? []
          : waiting.filter((question) =>
              hashOf(question.id).startsWith(wanted),
            );
      if (named.length > 1) return whichQuestion(named, language);
      if (named.length === 0 && waiting.length > 1)
        return whichQuestion(waiting, language);
      const question = named[0] ?? waiting[0]!;
      const answer =
        named.length === 1 ? typed.slice(first.length).trim() : typed;
      if (answer === "")
        return questionPrompt(question)(language, false, true).text;
      const response = responseTo(question, answer);
      if (response === undefined)
        return [
          phrase(language, "answerInvalid", { text: clip(answer, MAX_LABEL) }),
          ...optionLines(language, question),
          "",
          howToAnswer(language, question),
        ].join("\n");
      return await submit(question, response, language);
    },
    pending: (conversationId) => [
      ...waitingDrafts(conversationId).map(draftPrompt),
      ...deps.proposals.pending(conversationId).map(proposalPrompt),
      ...pendingQuestions()
        .filter((question) => question.conversationId === conversationId)
        .map(questionPrompt),
    ],
  };
}
