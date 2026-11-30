/**
 * What eta says to a chat platform on its own, in each language a channel can have. A phrase has
 * both languages or the file does not compile. What people and agents wrote (a draft's title, a
 * question, a reply) is never here: it goes as written.
 */
import type { ChannelLanguage } from "@eta/client-contracts";

const PHRASES = {
  helpCommand: {
    en: "List what this bot can do",
    zh: "列出这个 bot 能做什么",
  },
  pendingCommand: {
    en: "Show what is waiting for your decision in eta",
    zh: "显示 eta 里等你决定的事项",
  },
  memberCommand: { en: "Send to {name}", zh: "发给 {name}" },
  memberGone: {
    en: "That member is no longer in the group",
    zh: "该成员已不在群里",
  },
  memberUsage: {
    en: "Usage: /{alias} followed by what to say",
    zh: "用法:/{alias} 后面写要说的话",
  },
  noCommand: {
    en: "There is no command /{name}.",
    zh: "没有 /{name} 这个命令。",
  },
  commands: { en: "Commands:", zh: "命令:" },
  noMenu: {
    en: "This chat has no command menu: type a command, like /pending, as a message.",
    zh: "这个聊天没有命令菜单:把命令当作消息直接输入,例如 /pending。",
  },
  anythingElse: {
    en: "Anything else you write here goes to {name} in eta, for its agent to read.",
    zh: "你在这里写的其他内容会写进 eta 的 {name},供 agent 阅读。",
  },
  nothingWaiting: {
    en: "Nothing is waiting for you.",
    zh: "没有等你处理的事项。",
  },
  draftHeading: {
    en: "Task draft, waiting for your decision",
    zh: "任务草稿,等你决定",
  },
  draftOpen: {
    en: "To change it before accepting, open it in eta.",
    zh: "要先修改再接受,请在 eta 里打开。",
  },
  draftDecideByCommand: {
    en: "Reply /accept {code} to accept it or /discard {code} to discard it. To change it first, open it in eta.",
    zh: "回复 /accept {code} 接受,回复 /discard {code} 丢弃。要先修改,请在 eta 里打开。",
  },
  draftWhich: {
    en: "Several drafts are waiting. Say which one, with its code:",
    zh: "有多份草稿在等,请带上草稿码说明是哪一份:",
  },
  acceptCommand: {
    en: "Accept a task draft or a Captain proposal, with its code (the code can be left out when only one waits)",
    zh: "接受任务草稿或 Captain 的提案,带上码(只有一项在等时可省略)",
  },
  discardCommand: {
    en: "Discard a task draft or reject a Captain proposal, with its code (the code can be left out when only one waits)",
    zh: "丢弃任务草稿或拒绝 Captain 的提案,带上码(只有一项在等时可省略)",
  },
  proposalHeading: {
    en: "Captain proposes: {kind}. Waiting for your decision",
    zh: "Captain 提议:{kind},等你决定",
  },
  proposalKindRoutine: { en: "a new routine", zh: "新建定时任务" },
  proposalKindGroup: { en: "a new group", zh: "新建群聊" },
  proposalKindAgent: { en: "a new agent", zh: "新建智能体" },
  proposalKindOther: { en: "a proposal", zh: "一项提案" },
  proposalOpen: {
    en: "To see all of it first, open it in eta.",
    zh: "要先查看全部内容,请在 eta 里打开。",
  },
  proposalDecideByCommand: {
    en: "Reply /accept {code} to create it or /discard {code} to reject it. To see all of it first, open it in eta.",
    zh: "回复 /accept {code} 创建,回复 /discard {code} 拒绝。要先查看全部内容,请在 eta 里打开。",
  },
  proposalCreate: { en: "Create", zh: "创建" },
  proposalReject: { en: "Reject", zh: "拒绝" },
  proposalGone: {
    en: "That proposal is not waiting for a decision any more",
    zh: "这项提案已经处理过了",
  },
  proposalCreated: {
    en: "Created {kind}: {name}",
    zh: "已创建:{kind} {name}",
  },
  proposalRejected: {
    en: "Rejected, nothing was created",
    zh: "已拒绝,没有创建",
  },
  proposalFailed: {
    en: "Confirmed, but it could not be created: {error}",
    zh: "已确认,但创建失败:{error}",
  },
  waitingWhich: {
    en: "Several things are waiting. Say which one, with its code:",
    zh: "有多项在等,请带上码说明是哪一项:",
  },
  detailSchedule: { en: "When: {value}", zh: "时间:{value}" },
  detailTimezone: { en: "Time zone: {value}", zh: "时区:{value}" },
  detailBrief: { en: "Brief: {value}", zh: "内容:{value}" },
  detailMembers: { en: "Members: {value}", zh: "成员:{value}" },
  detailGoal: { en: "Goal: {value}", zh: "目标:{value}" },
  detailProject: { en: "Project: {value}", zh: "项目:{value}" },
  detailRuntime: { en: "Runtime: {value}", zh: "运行时:{value}" },
  detailModel: { en: "Model: {value}", zh: "模型:{value}" },
  accept: { en: "Accept", zh: "接受" },
  discard: { en: "Discard", zh: "丢弃" },
  questionHeading: { en: "An agent is asking you", zh: "有 agent 在问你" },
  questionOpen: { en: "Answer it in eta.", zh: "请在 eta 里回答。" },
  answerSingle: {
    en: "Reply /answer 2 with the number of your choice, or its text. With several questions waiting, use /answer {code} 2. To give no answer, reply /answer x.",
    zh: "回复 /answer 2 作答(选项编号或原文)。有多个待答提问时用 /answer {code} 2。不想回答就回复 /answer x。",
  },
  answerMulti: {
    en: "Reply /answer 1,3 with the numbers of your choices, or their texts, separated by commas. With several questions waiting, use /answer {code} 1,3. To give no answer, reply /answer x.",
    zh: "回复 /answer 1,3 作答(多个选项编号或原文,用逗号分隔)。有多个待答提问时用 /answer {code} 1,3。不想回答就回复 /answer x。",
  },
  answerFree: {
    en: "Reply /answer followed by your answer. With several questions waiting, use /answer {code} followed by your answer.",
    zh: "回复 /answer 加上你的回答。有多个待答提问时用 /answer {code} 加上你的回答。",
  },
  answerInvalid: {
    en: '"{text}" is not one of the options. Options:',
    zh: "“{text}”不是选项之一。选项:",
  },
  questionClipped: {
    en: "Long options are cut short here; the full text is in eta.",
    zh: "过长的选项在这里被截短,完整内容在 eta 里。",
  },
  questionWhich: {
    en: "Several questions are waiting. Say which one, with its code:",
    zh: "有多个问题在等,请带上提问码说明是哪一个:",
  },
  answerCommand: {
    en: "Answer an agent's question: the number or text of an option, or your own words (add its code when several wait)",
    zh: "回答 agent 的提问:选项编号或原文,或直接写回答(有多个在等时带上提问码)",
  },
  noAnswer: { en: "No answer", zh: "不回答" },
  draftGone: {
    en: "That draft is not here any more",
    zh: "这份草稿已经不在了",
  },
  questionGone: {
    en: "That question is not waiting for an answer any more",
    zh: "这个问题已经不再等待回答",
  },
  agentGone: {
    en: "The agent is no longer waiting for that answer",
    zh: "agent 已经不再等这个回答",
  },
  buttonUnknown: {
    en: "That button is not one this bot understands",
    zh: "这个按钮 bot 不认识",
  },
  accepted: {
    en: "Accepted: #{number} {title}",
    zh: "已接受:#{number} {title}",
  },
  discarded: {
    en: "Discarded, no task was made",
    zh: "已丢弃,没有创建任务",
  },
  noAnswerGiven: { en: "No answer given", zh: "已选择不回答" },
  answered: { en: "Answered: {option}", zh: "已回答:{option}" },
  /** The line in front of what the user wrote in eta, when it goes to a chat app. */
  fromEta: { en: "You (eta):", zh: "你（eta）：" },
  /** The line in front of what a sender wrote in one chat app, when it goes to the senders of another. */
  fromSender: { en: "{name} ({platform}):", zh: "{name}（{platform}）：" },
  fileNotSent: {
    en: "[File {file} could not be sent here. It is in the eta conversation.]",
    zh: "[文件 {file} 未能发到这里,请在 eta 里查看]",
  },
  fileUnsupported: {
    en: "This chat app cannot receive files from eta yet, so {file} was not sent. It is in the eta conversation.",
    zh: "该渠道暂不支持发文件,{file} 没有发出。文件在 eta 的对话里。",
  },
} satisfies Record<string, Record<ChannelLanguage, string>>;

export type PhraseKey = keyof typeof PHRASES;

/** A phrase in a language; `{name}` in it is filled from `values`, once, so a value is never read as a marker. */
export function phrase(
  language: ChannelLanguage,
  key: PhraseKey,
  values: Record<string, string | number> = {},
): string {
  return PHRASES[key][language].replaceAll(
    /\{(\w+)\}/g,
    (marker, name: string) => (name in values ? String(values[name]) : marker),
  );
}
