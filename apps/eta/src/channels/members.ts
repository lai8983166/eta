/**
 * The commands that name a group's members. A platform's command name holds lowercase letters,
 * digits and underscores, at most 32 of them, so a member's name cannot be it as it is: the name
 * is cut down to ASCII, and a member whose name leaves nothing (a name in Chinese), or that shares
 * what is left with another member, is told apart by the end of its id.
 *
 * The aliases come from the members' names and ids alone, never from the order they are listed in,
 * so a command a person typed yesterday still names the same member today.
 */

export interface GroupMember {
  id: string;
  name: string;
}

export interface MemberCommand {
  /** The command's name, no slash: `to_` and what follows. */
  alias: string;
  member: GroupMember;
}

const PREFIX = "to_";
const MAX_COMMAND = 32;
/** The most of a name's ASCII form kept, so a suffix after it still fits. */
const MAX_SLUG = 20;
const SUFFIX = 6;

function slugOf(name: string): string {
  return name
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036F]/g, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "")
    .slice(0, MAX_SLUG)
    .replaceAll(/_+$/g, "");
}

function tailOf(id: string, length: number): string {
  const plain = id.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return plain.slice(-length);
}

/** One command for each member, in the order `members` lists them. */
export function memberCommands(
  members: readonly GroupMember[],
): MemberCommand[] {
  const slugs = new Map<string, number>();
  for (const member of members) {
    const slug = slugOf(member.name);
    slugs.set(slug, (slugs.get(slug) ?? 0) + 1);
  }
  const taken = new Set<string>();
  const aliases = new Map<string, string>();
  // By id, so which of two members that need telling apart gets which alias does not depend on the list's order.
  for (const member of [...members].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const slug = slugOf(member.name);
    let alias = slug !== "" && slugs.get(slug) === 1 ? PREFIX + slug : "";
    for (let length = SUFFIX; alias === "" || taken.has(alias); length += 2) {
      const tail = tailOf(member.id, length);
      const room = MAX_COMMAND - PREFIX.length - tail.length - 1;
      alias =
        slug === ""
          ? PREFIX + tail
          : `${PREFIX}${slug.slice(0, room)}_${tail}`.slice(0, MAX_COMMAND);
      if (length > member.id.length) break;
    }
    taken.add(alias);
    aliases.set(member.id, alias);
  }
  return members.map((member) => ({ alias: aliases.get(member.id)!, member }));
}
