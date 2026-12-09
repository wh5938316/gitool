import { useState } from "react"
import { useTranslation } from "react-i18next"

import { ClaudeIcon } from "@/components/brand-icons"
import { copyAndSay } from "@/components/status-pill"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { loginOf, pictureOf } from "@/features/commits/avatars"
import { agentOf, faceTone, initials, peopleOf, shownName } from "@/features/commits/person"
import { useCommitAvatar } from "@/features/commits/queries"
import { perLanguage } from "@/i18n"
import type { CommitPerson } from "@/lib/bindings/CommitPerson"
import type { CommitSummary } from "@/lib/bindings/CommitSummary"
import { cn } from "@/lib/utils"

/**
 * The people of a commit on screen: a face each (the picture of the GitHub account GitHub
 * matched their address to, when the backend knows it; else an agent's mark, or initials on a
 * colour of their own), small and overlapping under a row's subject, beside their names at the
 * top of a commit. Their names and addresses are a hover away; a click on an address copies it.
 */

/** A face's colour, by `faceTone`: the palette's soft grounds with their own ink. */
const FACE_COLOURS = [
  "bg-tint-soft text-tint",
  "bg-ok-soft text-ok",
  "bg-warn-soft text-warn",
  "bg-err-soft text-err",
  "bg-pill text-fg-2",
]

/** xs in a row (its line of caption type), sm beside a name, md in a card of people. */
const FACE_SIZES = {
  xs: "size-3.5 text-[7.5px]",
  sm: "size-4 text-[8px]",
  md: "size-6 text-[10px]",
}

/**
 * Pictures that have loaded once: a face that mounts later with one of them shows it at once
 * (from the browser's cache) instead of its own drawing for a moment.
 */
const loadedPictures = new Set<string>()

/**
 * A person's face: their own drawing (an agent's mark, or their initials, two letters only at
 * the largest size), and over it the picture (`picture`, from wherever it was found; else the
 * person's own `avatarUrl`) once it has loaded. A picture that fails to load leaves the drawing.
 * The box is the same either way, so nothing moves when a picture comes. `waiting` marks a face
 * whose picture is still being asked for (`data-face-waiting`, for the self-tests).
 */
export function Face({
  person,
  size,
  picture,
  waiting = false,
  className,
}: {
  person: CommitPerson
  size: keyof typeof FACE_SIZES
  picture?: string | null
  waiting?: boolean
  className?: string
}) {
  const [failed, setFailed] = useState<string | null>(null)
  const [, setLoaded] = useState(0)
  const url = picture ?? person.avatarUrl
  const usable = url !== null && url !== failed
  const shown = usable && loadedPictures.has(url)
  const agent = agentOf(person.email) === "claude"
  const kind = shown ? "picture" : agent ? "agent" : "initials"
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full select-none",
        FACE_SIZES[size],
        shown || agent ? "bg-pill" : FACE_COLOURS[faceTone(person)],
        kind === "initials" && "leading-none font-semibold",
        className
      )}
      data-face={kind}
      data-face-agent={kind === "agent" ? "claude" : undefined}
      data-face-waiting={waiting || (usable && !shown) ? "" : undefined}
    >
      {!shown &&
        (agent ? <ClaudeIcon className="size-[68%]" /> : initials(person, size === "md" ? 2 : 1))}
      {usable && (
        <img
          src={url}
          alt=""
          draggable={false}
          // GitHub is not told which page shows its pictures.
          referrerPolicy="no-referrer"
          decoding="async"
          onLoad={() => {
            loadedPictures.add(url)
            setLoaded((count) => count + 1)
          }}
          onError={() => {
            setFailed(url)
          }}
          className={cn("absolute inset-0 size-full object-cover", !shown && "opacity-0")}
          data-face-picture
        />
      )}
    </span>
  )
}

/**
 * A person's face with their picture asked for (`useCommitAvatar`, in the repository of the
 * `AvatarScope` around); `commit` is the commit the face belongs to.
 */
function PersonFace({
  person,
  commit,
  size,
  className,
}: {
  person: CommitPerson
  commit: string
  size: keyof typeof FACE_SIZES
  className?: string
}) {
  const { avatar, waiting } = useCommitAvatar(person.email, commit)
  return (
    <Face
      person={person}
      size={size}
      picture={pictureOf(avatar)}
      waiting={waiting}
      className={className}
    />
  )
}

const listOf = perLanguage("en", (locale) => new Intl.ListFormat(locale, { type: "conjunction" }))

/** An address that copies itself on a click, saying so at the foot of the window. */
function Address({ email }: { email: string }) {
  const { t } = useTranslation()
  if (email === "")
    return <span className="text-cap text-faint">{t("commits.people.noAddress")}</span>
  return (
    <button
      type="button"
      data-person-address={email}
      aria-label={t("commits.people.copyAddress", { email })}
      onClick={() => {
        void copyAndSay(
          email,
          t("commits.people.addressCopied"),
          t("commits.people.addressNotCopied")
        )
      }}
      className="max-w-full cursor-copy truncate rounded-xs text-left text-cap text-muted-foreground decoration-faint decoration-dotted underline-offset-[3px] hover:text-fg-2 hover:underline"
    >
      {email}
    </button>
  )
}

/**
 * One person in a card: their face, name, role and address, and the GitHub account their
 * picture is of (after the role, on the same line, so that it coming changes no height).
 */
function PersonRow({
  person,
  commit,
  author,
}: {
  person: CommitPerson
  commit: string
  author: boolean
}) {
  const { t } = useTranslation()
  const { avatar, waiting } = useCommitAvatar(person.email, commit)
  const login = loginOf(avatar)
  return (
    <li className="flex min-w-0 items-center gap-2" data-person-card-row>
      <Face person={person} size="md" picture={pictureOf(avatar)} waiting={waiting} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="min-w-0 truncate text-xs font-medium text-fg" data-person-name>
            {shownName(person)}
          </span>
          <span className="shrink-0 text-tiny text-muted-foreground">
            {author ? t("commits.card.author") : t("commits.people.coAuthor")}
          </span>
          {login !== null && (
            <span
              className="min-w-0 shrink truncate text-tiny text-faint"
              data-person-login={login}
            >
              @{login}
            </span>
          )}
        </div>
        <Address email={person.email} />
      </div>
    </li>
  )
}

/** People one under another, each with their face, name, role and address. */
function PeopleList({
  people,
  commit,
  authorFirst,
  leftOut,
}: {
  people: ReadonlyArray<CommitPerson>
  /** The commit that names them. */
  commit: string
  /** The first of `people` is the author. */
  authorFirst: boolean
  /** How many more co-authors the commit names than it carries. */
  leftOut: number
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-2.5">
      <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto">
        {people.map((person, at) => (
          <PersonRow
            // oxlint-disable-next-line react/no-array-index-key -- a commit's people never move
            key={at}
            person={person}
            commit={commit}
            author={authorFirst && at === 0}
          />
        ))}
      </ul>
      {leftOut > 0 && (
        <p className="text-cap text-muted-foreground">
          {t("commits.people.more", { count: leftOut })}
        </p>
      )}
    </div>
  )
}

/** How many faces a row shows before "+N". */
const ROW_FACES = 3

/**
 * Under a row's subject: the faces of its people, overlapping, and the author's name; a card of
 * everyone (names, roles, addresses that copy) on hover or keyboard focus.
 */
export function RowPeople({ commit }: { commit: CommitSummary }) {
  const { t } = useTranslation()
  const people = peopleOf(commit)
  const shown = people.slice(0, ROW_FACES)
  const more = people.length - shown.length + commit.coAuthorsLeftOut
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={500}
        render={
          <button
            type="button"
            data-commit-people={commit.id}
            aria-label={t("commits.row.people", {
              names: listOf().format(people.map(shownName)),
            })}
            className="flex min-w-0 items-center gap-1 rounded-xs text-left"
          />
        }
      >
        <span className="flex shrink-0 items-center" data-faces>
          {shown.map((person, at) => (
            <PersonFace
              // oxlint-disable-next-line react/no-array-index-key -- a commit's people never move
              key={at}
              person={person}
              commit={commit.id}
              size="xs"
              className={cn(at > 0 && "-ml-1", "ring-[1.5px] ring-card")}
            />
          ))}
          {more > 0 && (
            <span className="ml-0.5 text-tiny tabular-nums" data-faces-more>
              +{more}
            </span>
          )}
        </span>
        <span className="min-w-0 truncate" data-commit-author>
          {shownName(commit.author)}
        </span>
      </HoverCardTrigger>
      <HoverCardContent className="w-80" data-commit-people-card={commit.id}>
        <PeopleList
          people={people}
          commit={commit.id}
          authorFirst
          leftOut={commit.coAuthorsLeftOut}
        />
      </HoverCardContent>
    </HoverCard>
  )
}

/**
 * One person at the top of a commit: their face and name. On hover or keyboard focus, who they
 * are and their address; a click copies the address (when the commit gives one).
 */
function PersonChip({
  person,
  commit,
  author,
}: {
  person: CommitPerson
  commit: string
  author: boolean
}) {
  const { t } = useTranslation()
  const { avatar, waiting } = useCommitAvatar(person.email, commit)
  const login = loginOf(avatar)
  const name = shownName(person)
  const shape =
    "flex min-w-0 items-center gap-1 rounded-xs text-left decoration-faint decoration-dotted underline-offset-[3px]"
  const marks = {
    "data-commit-person": person.email,
    "data-commit-author": author ? "" : undefined,
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          person.email === "" ? (
            <span className={shape} {...marks} />
          ) : (
            <button
              type="button"
              aria-label={t("commits.people.copyAddress", { email: person.email })}
              onClick={() => {
                void copyAndSay(
                  person.email,
                  t("commits.people.addressCopied"),
                  t("commits.people.addressNotCopied")
                )
              }}
              className={cn(shape, "cursor-copy hover:underline")}
              {...marks}
            />
          )
        }
      >
        <Face person={person} size="sm" picture={pictureOf(avatar)} waiting={waiting} />
        <span className="min-w-0 truncate">{name}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-[min(28rem,calc(100vw-2rem))] flex-col items-start gap-0.5">
        <span>
          <span className="font-semibold">{name}</span>
          <span className="opacity-70">
            {" · "}
            {author ? t("commits.card.author") : t("commits.people.coAuthor")}
          </span>
        </span>
        {person.email !== "" && (
          <>
            <span className="font-mono break-all">{person.email}</span>
            {login !== null && (
              <span className="opacity-70" data-person-picture-from={login}>
                {t("commits.people.githubPicture", { login })}
              </span>
            )}
            <span className="opacity-70">{t("common.copy.clickToCopy")}</span>
          </>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

/** How many people the top of a commit names before "+N". */
const TOP_PEOPLE = 4

/**
 * The top of a commit: its people side by side, face and name, the author first; past a few,
 * "+N" shows the rest in a card. One line, never taller than a name.
 */
export function TopPeople({ commit }: { commit: CommitSummary }) {
  const { t } = useTranslation()
  const people = peopleOf(commit)
  const shown = people.slice(0, TOP_PEOPLE)
  const rest = people.slice(TOP_PEOPLE)
  const more = rest.length + commit.coAuthorsLeftOut
  return (
    <span className="flex min-w-0 items-center gap-2.5" data-commit-people={commit.id}>
      {shown.map((person, at) => (
        // oxlint-disable-next-line react/no-array-index-key -- a commit's people never move
        <PersonChip key={at} person={person} commit={commit.id} author={at === 0} />
      ))}
      {more > 0 && (
        <HoverCard>
          <HoverCardTrigger
            delay={300}
            render={
              <button
                type="button"
                aria-label={t("commits.people.more", { count: more })}
                className="shrink-0 rounded-xs text-tiny tabular-nums"
                data-people-more
              />
            }
          >
            +{more}
          </HoverCardTrigger>
          <HoverCardContent className="w-80" data-commit-people-card={commit.id}>
            <PeopleList
              people={rest}
              commit={commit.id}
              authorFirst={false}
              leftOut={commit.coAuthorsLeftOut}
            />
          </HoverCardContent>
        </HoverCard>
      )}
    </span>
  )
}
