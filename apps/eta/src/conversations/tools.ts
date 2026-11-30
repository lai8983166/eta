/**
 * The tools an agent has because it is in a conversation: reaching the other members,
 * looking at the room it is in, looking at the images the user attached, and handing the user a
 * file. They are registered on each (agent x conversation) session when
 * it opens (`sessionTools`), so they know which conversation and which agent they speak for
 * without being told.
 */
import type { KernelTool } from "@eta/core";
import type { Engine } from "./engine";
import { defineTool, text, toKernelTool, toolError } from "@eta/harness";
import { Type } from "typebox";

export function conversationTools(
  engine: Engine,
  conversationId: string,
  agentId: string,
): KernelTool[] {
  const mention = defineTool({
    name: "mention",
    description:
      "Say something to other members of this conversation and wake them. Name them as they are " +
      "named in the conversation. They see your message and answer in the conversation; you do not " +
      "wait for them. A thread has a limited number of wake-ups, so mention only when someone else " +
      "has to act or know.",
    parameters: Type.Object({
      agents: Type.Array(Type.String(), {
        minItems: 1,
        description: "The names of the members to wake",
      }),
      message: Type.String({
        description: "What you want them to do or to know",
      }),
    }),
    execute(args) {
      const result = engine.mention({
        conversationId,
        agentId,
        names: args.agents,
        text: args.message,
      });
      return result.ok ? text(result.text) : toolError(result.text);
    },
  });

  const info = defineTool({
    name: "conversation_info",
    description:
      "Who is in this conversation, its goal and what has been decided, and the project directory it works in.",
    parameters: Type.Object({}),
    execute() {
      return text(engine.describe(conversationId, agentId));
    },
  });

  const readImage = defineTool({
    name: "read_image",
    description:
      "Look at an image the user attached in this conversation. Name it by the attachment id or by " +
      "the path you were told for it. Only this conversation's attachments can be read; the answer " +
      "is the image itself, or an error when your model does not support images.",
    parameters: Type.Object({
      file: Type.String({ description: "The attachment id or its path" }),
    }),
    async execute(args) {
      try {
        const image = await engine.image(conversationId, agentId, args.file);
        return {
          content: [
            {
              type: "image" as const,
              data: image.dataBase64,
              mimeType: image.mime,
            },
          ],
          details: undefined,
        };
      } catch (error) {
        return toolError(
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  });

  const sendFile = defineTool({
    name: "send_file",
    description:
      "Hand a file to the user. It appears in this conversation as a message from you: an image is " +
      "shown as a picture, anything else as a file. When this turn was started by a message from a " +
      "chat app, the file is also sent to that sender's direct chat, and nowhere else; " +
      "for any other turn it stays in the conversation, and the result says so. The path is " +
      "absolute, or relative to the project directory. Any file on the machine eta runs on that " +
      "eta can read can be sent; directories and empty files are refused. At most 20 MB. How the chat app " +
      "shows the file, as a picture or as a file, depends on the platform, the type and the size. " +
      "It reads files on the machine eta " +
      "runs on, so a session on another machine cannot use it. The caption is a short text shown " +
      "with the file.",
    parameters: Type.Object({
      path: Type.String({ description: "The file to send" }),
      caption: Type.Optional(
        Type.String({ description: "A short text to show with the file" }),
      ),
    }),
    async execute(args) {
      try {
        return text(
          await engine.sendFile({
            conversationId,
            agentId,
            path: args.path,
            caption: args.caption ?? "",
          }),
        );
      } catch (error) {
        return toolError(
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  });

  return [
    toKernelTool(mention, () => undefined),
    toKernelTool(info, () => undefined),
    toKernelTool(readImage, () => undefined),
    toKernelTool(sendFile, () => undefined),
  ] as KernelTool[];
}
