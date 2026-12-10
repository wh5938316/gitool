// Icons from Nucleo's micro family (a 20px grid, 2px strokes), licensed artwork. Each is
// named after its Nucleo label (`code-branch` is CodeBranchIcon); paths are copied unchanged.
// Copyright © Nucleo
// Version 1.3, January 3, 2024
// Nucleo Icons
// https://nucleoapp.com/
// - Redistribution of icons is prohibited.
// - Icons are restricted for use only within the product they are bundled with.
// For more details:
// https://nucleoapp.com/license
import type * as React from "react"

export type IconProps = Omit<React.ComponentProps<"svg">, "children">
export type IconComponent = (props: IconProps) => React.ReactElement

/**
 * The frame every icon shares. Hidden from screen readers unless it is given a label. 24px
 * when nothing sizes it, as the icons before these were; in practice a `size-*` class or the
 * parent's `[&_svg]` rule always does. Children passed in at run time (Base UI's Select.Icon
 * gives its default "▼") are dropped: the paths are the only content.
 */
function Icon({ children, ...props }: React.ComponentProps<"svg">) {
  const labelled = props["aria-label"] !== undefined || props["aria-labelledby"] !== undefined
  return (
    <svg
      width={24}
      height={24}
      viewBox="0 0 20 20"
      aria-hidden={labelled ? undefined : true}
      {...props}
    >
      {children}
    </svg>
  )
}

export function ArchiveExportIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <polyline
        points="7 7 10 4 13 7"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="10"
        y1="4"
        x2="10"
        y2="11"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m14,2h0c-.552,0-1,.448-1,1h0c0,.552.448,1,1,1h0c1.105,0,2,.895,2,2v7c0,.552-.448,1-1,1h-1.719c-.459,0-.859.312-.97.757l-.121.485c-.111.445-.511.757-.97.757h-2.439c-.459,0-.859-.312-.97-.757l-.121-.485c-.111-.445-.511-.757-.97-.757h-1.719c-.552,0-1-.448-1-1v-7c0-1.105.895-2,2-2h0c.552,0,1-.448,1-1h0c0-.552-.448-1-1-1h0c-2.209,0-4,1.791-4,4v8c0,2.209,1.791,4,4,4h8c2.209,0,4-1.791,4-4V6c0-2.209-1.791-4-4-4Z"
        strokeWidth="0"
        fill="currentColor"
      />
    </Icon>
  )
}

export function ArchiveIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m14,2H6c-2.206,0-4,1.794-4,4v8c0,2.206,1.794,4,4,4h8c2.206,0,4-1.794,4-4V6c0-2.206-1.794-4-4-4Zm2,11c0,.552-.448,1-1,1h-1.719c-.459,0-.859.312-.97.757l-.121.485c-.111.445-.511.757-.97.757h-2.438c-.459,0-.859-.312-.97-.757l-.121-.485c-.111-.445-.511-.757-.97-.757h-1.719c-.552,0-1-.448-1-1v-7c0-1.105.895-2,2-2h8c1.105,0,2,.895,2,2v7Z"
        strokeWidth="0"
        fill="currentColor"
      />
    </Icon>
  )
}

export function ArrowDownToLineIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="17"
        y1="17"
        x2="3"
        y2="17"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="10"
        y1="3"
        x2="10"
        y2="13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <polyline
        points="5.5 8.5 10 13 14.5 8.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function ArrowLeftIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="17"
        y1="10"
        x2="3"
        y2="10"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <polyline
        points="8 5 3 10 8 15"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function ArrowRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="3"
        y1="10"
        x2="17"
        y2="10"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <polyline
        points="12 15 17 10 12 5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function ArrowUpFromLineIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="3"
        y1="17"
        x2="17"
        y2="17"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="10"
        y1="13"
        x2="10"
        y2="3"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <polyline
        points="14.5 7.5 10 3 5.5 7.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function BookBookmarkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="14"
        y1="16"
        x2="15"
        y2="16"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="m4,14V5c0-1.1046.8954-2,2-2h8c1.1046,0,2,.8954,2,2v7H6c-1.1046,0-2,.8954-2,2h0c0,1.1046.8954,2,2,2h4"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="m11.25,14h-3.5c-.4141,0-.75.3359-.75.75v4.5c0,.3203.2031.6055.5068.709.3037.1025.6387.0039.835-.248l1.1582-1.4893,1.1582,1.4893c.1445.1855.3652.2891.5918.2891.0811,0,.1631-.0137.2432-.041.3037-.1035.5068-.3887.5068-.709v-4.5c0-.4141-.3359-.75-.75-.75Z"
        fill="currentColor"
        strokeWidth="0"
        data-color="color-2"
      />
      <circle cx="8" cy="6" r="1" fill="currentColor" strokeWidth="0" data-color="color-2" />
      <circle cx="8" cy="9" r="1" fill="currentColor" strokeWidth="0" data-color="color-2" />
    </Icon>
  )
}

export function BulletListIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle
        cx="4"
        cy="4"
        r="1"
        fill="currentColor"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="9"
        y1="4"
        x2="17"
        y2="4"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="9"
        y1="8"
        x2="17"
        y2="8"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="4"
        cy="12"
        r="1"
        fill="currentColor"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="9"
        y1="12"
        x2="17"
        y2="12"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="9"
        y1="16"
        x2="17"
        y2="16"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function ChatBotIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="7"
        y1="4"
        x2="7"
        y2="7"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="7"
        cy="3"
        r="1"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="m13.475,7.439l-1.414-1.414c-.122-.123-.3-.172-.468-.133-.169.04-.305.164-.359.329l-.707,2.121c-.06.18-.013.378.121.512.095.095.223.146.354.146.053,0,.106-.008.158-.026l2.121-.707c.165-.055.289-.19.329-.359.04-.168-.011-.346-.133-.468Z"
        fill="currentColor"
        strokeWidth="0"
        data-color="color-2"
      />
      <path
        d="m8.328,7.028c-.003-.009-.504-.019-.507-.028h-1.822c-1.657,0-3,1.343-3,3v4c0,1.657,1.343,3,3,3h8c1.657,0,3-1.343,3-3v-3.24"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="14.5"
        cy="5"
        r="3"
        fill="currentColor"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <circle cx="7" cy="11.5" r="1" strokeWidth="0" fill="currentColor" />
      <circle cx="13" cy="11.5" r="1" strokeWidth="0" fill="currentColor" />
      <path
        d="m9,13h2c.276,0,.5.224.5.5h0c0,.828-.672,1.5-1.5,1.5h0c-.828,0-1.5-.672-1.5-1.5h0c0-.276.224-.5.5-.5Z"
        strokeWidth="0"
        fill="currentColor"
      />
    </Icon>
  )
}

export function CheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <polyline
        points="4 11 8 15 16 5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <polyline
        points="3.5 7.5 10 14 16.5 7.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function ChevronExpandYIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <polyline
        points="13 7 10 4 7 7"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <polyline
        points="13 13 10 16 7 13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
    </Icon>
  )
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <polyline
        points="7.5 16.5 14 10 7.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function ChevronUpIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <polyline
        points="16.5 12.5 10 6 3.5 12.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function CircleInfoIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m10,2C5.589,2,2,5.589,2,10s3.589,8,8,8,8-3.589,8-8S14.411,2,10,2Zm1,12c0,.552-.447,1-1,1s-1-.448-1-1v-4.5c0-.552.447-1,1-1s1,.448,1,1v4.5Zm-1-6.5c-.689,0-1.25-.561-1.25-1.25s.561-1.25,1.25-1.25,1.25.561,1.25,1.25-.561,1.25-1.25,1.25Z"
        strokeWidth="0"
        fill="currentColor"
      />
    </Icon>
  )
}

export function CloneIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m13,7h2c1.105,0,2,.895,2,2v6c0,1.105-.895,2-2,2h-6c-1.105,0-2-.895-2-2v-2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <rect
        x="3"
        y="3"
        width="10"
        height="10"
        rx="2"
        ry="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function CloudDownloadIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="10"
        y1="15"
        x2="10"
        y2="10"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <polygon
        points="11.75 15 10 17 8.25 15 11.75 15"
        fill="currentColor"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m14.166,12.488c1.672-.809,2.834-2.506,2.834-4.488,0-2.761-2.239-5-5-5-2.49,0-4.539,1.826-4.92,4.208-.336-.13-.698-.208-1.08-.208-1.657,0-3,1.343-3,3,0,1.462,1.047,2.677,2.432,2.943"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function CodeActionIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="10"
        y1="7"
        x2="10"
        y2="13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <circle
        cx="10"
        cy="5"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="10"
        cy="15"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function CodeBranchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="6"
        y1="7"
        x2="6"
        y2="13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m6,12h0c0-1.1046.8954-2,2-2h4c1.1046,0,2-.8954,2-2v-1"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <circle
        cx="6"
        cy="5"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="14"
        cy="5"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="6"
        cy="15"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function CodeMergeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="6"
        y1="7"
        x2="6"
        y2="17"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m13,14c-3.866,0-7-3.134-7-7"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <circle
        cx="6"
        cy="5"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="15"
        cy="14"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function CodePullRequestClosedIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="5"
        y1="7"
        x2="5"
        y2="13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="15"
        y1="10"
        x2="15"
        y2="13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="17"
        y1="7"
        x2="13"
        y2="3"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="13"
        y1="7"
        x2="17"
        y2="3"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="5"
        cy="15"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="5"
        cy="5"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="15"
        cy="15"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function CodePullRequestIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="5"
        y1="7"
        x2="5"
        y2="13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m15,13v-6c0-1.1046-.8954-2-2-2h-1"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <polygon
        points="12 6.75 10 5 12 3.25 12 6.75"
        fill="currentColor"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <circle
        cx="5"
        cy="15"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="5"
        cy="5"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <circle
        cx="15"
        cy="15"
        r="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function CursorRaysIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="9"
        y1="3"
        x2="9"
        y2="4.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="13.2426"
        y1="4.7574"
        x2="12.182"
        y2="5.818"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="4.7574"
        y1="13.2426"
        x2="5.818"
        y2="12.182"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="3"
        y1="9"
        x2="4.5"
        y2="9"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="4.7574"
        y1="4.7574"
        x2="5.818"
        y2="5.818"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="17"
        y1="17"
        x2="13"
        y2="13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="m8.9487,8.3162l6.9062,2.3021c.4226.1409.4639.7223.0655.9216l-2.9203,1.4602-1.4602,2.9203c-.1992.3984-.7807.3571-.9216-.0655l-2.3021-6.9062c-.1303-.3909.2416-.7627.6325-.6325Z"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function DotsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="1.5" fill="currentColor" strokeWidth="0" data-color="color-2" />
      <circle cx="16.5" cy="10" r="1.5" strokeWidth="0" fill="currentColor" />
      <circle cx="3.5" cy="10" r="1.5" strokeWidth="0" fill="currentColor" />
    </Icon>
  )
}

export function ExternalLinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <polyline
        points="12 12 12 8 8 8"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="3"
        y1="17"
        x2="12"
        y2="8"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m7.95,17h5.05c1.657,0,3-1.343,3-3V6c0-1.657-1.343-3-3-3h-6c-1.657,0-3,1.343-3,3v5.05"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function FileCheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m4,7h3c.552,0,1-.448,1-1v-3"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="2"
        fill="currentColor"
      />
      <path
        d="m16,7.651v-1.651c0-1.657-1.343-3-3-3h-4.586c-.265,0-.52.105-.707.293l-3.414,3.414c-.188.188-.293.442-.293.707v6.586c0,1.657,1.343,3,3,3h.541"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <polyline
        points="10 14.5 12.25 17 17 11"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
    </Icon>
  )
}

export function FileContentIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m4,7h3c.552,0,1-.448,1-1v-3"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="2"
        fill="currentColor"
      />
      <line
        x1="12.5"
        y1="9"
        x2="10"
        y2="9"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="12.5"
        y1="13"
        x2="7.5"
        y2="13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m16,14v-8c0-1.657-1.343-3-3-3h-4.586c-.265,0-.52.105-.707.293l-3.414,3.414c-.188.188-.293.442-.293.707v6.586c0,1.657,1.343,3,3,3h6c1.657,0,3-1.343,3-3Z"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function FolderIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m10,6H3v-1.5c0-.828.672-1.5,1.5-1.5h2.965c.334,0,.647.167.832.445l1.703,2.555Z"
        fill="currentColor"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m3,6h12.5c.828,0,1.5.672,1.5,1.5v6.5c0,1.656-1.344,3-3,3H6c-1.656,0-3-1.344-3-3V6h0Z"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function FolderOpenIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m13.5,6h-3.5l-1.703-2.555c-.185-.278-.498-.445-.832-.445h-2.965c-.828,0-1.5.672-1.5,1.5v9.5c0,.781.299,1.491.789,2.025-.254-.42-.365-.931-.248-1.459l1.111-5c.203-.915,1.015-1.566,1.952-1.566h8.396v-.5c0-.828-.672-1.5-1.5-1.5Z"
        fill="currentColor"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m14.041,17H5.493c-1.279,0-2.23-1.185-1.952-2.434l1.111-5c.203-.915,1.015-1.566,1.952-1.566h8.548c1.279,0,2.23,1.185,1.952,2.434l-1.111,5c-.203.915-1.015,1.566-1.952,1.566Z"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function FolderPlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m10,6H3v-1.5c0-.828.672-1.5,1.5-1.5h2.965c.334,0,.647.167.832.445l1.703,2.555Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        fill="currentColor"
      />
      <line
        x1="14"
        y1="17"
        x2="14"
        y2="11"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="11"
        y1="14"
        x2="17"
        y2="14"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m17,9.239v-1.739c0-.828-.672-1.5-1.5-1.5H3v8c0,1.657,1.343,3,3,3h3.239"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function FolderSearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m10,6H3v-1.5c0-.828.672-1.5,1.5-1.5h2.965c.334,0,.647.167.832.445l1.703,2.555Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        fill="currentColor"
      />
      <circle
        cx="13.5"
        cy="13.5"
        r="2.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m17,8.636v-1.136c0-.828-.672-1.5-1.5-1.5H3v8c0,1.657,1.343,3,3,3h2.636"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="17"
        y1="17"
        x2="15.268"
        y2="15.268"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
    </Icon>
  )
}

export function FolderXmarkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m10,6H3v-1.5c0-.828.672-1.5,1.5-1.5h2.965c.334,0,.647.167.832.445l1.703,2.555Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        fill="currentColor"
      />
      <line
        x1="11.5"
        y1="17"
        x2="17"
        y2="11.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m17,8v-.5c0-.828-.672-1.5-1.5-1.5H3v8c0,1.657,1.343,3,3,3h2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="11.5"
        y1="11.5"
        x2="17"
        y2="17"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
    </Icon>
  )
}

export function GearIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m17.447,8.605l-1.278-.639c-.101-.307-.227-.602-.371-.887l.453-1.359c.12-.359.026-.756-.241-1.023l-.707-.707c-.267-.268-.664-.362-1.023-.242l-1.36.453c-.285-.144-.58-.269-.887-.371l-.639-1.278c-.17-.339-.516-.553-.895-.553h-1c-.379,0-.725.214-.895.553l-.639,1.278c-.307.101-.602.227-.887.371l-1.36-.453c-.359-.12-.756-.026-1.023.242l-.707.707c-.268.268-.361.664-.241,1.023l.453,1.359c-.144.285-.269.58-.371.887l-1.278.639c-.339.169-.553.516-.553.895v1c0,.379.214.725.553.895l1.278.639c.101.307.227.602.371.887l-.453,1.359c-.12.359-.026.756.241,1.023l.707.707c.19.191.446.293.707.293.105,0,.213-.017.316-.051l1.36-.453c.285.144.58.269.887.371l.639,1.278c.17.339.516.553.895.553h1c.379,0,.725-.214.895-.553l.639-1.278c.307-.101.602-.227.887-.371l1.36.453c.104.035.211.051.316.051.261,0,.517-.103.707-.293l.707-.707c.268-.268.361-.664.241-1.023l-.453-1.359c.144-.285.269-.58.371-.887l1.278-.639c.339-.169.553-.516.553-.895v-1c0-.379-.214-.725-.553-.895Zm-7.447,4.395c-1.657,0-3-1.343-3-3s1.343-3,3-3,3,1.343,3,3-1.343,3-3,3Z"
        strokeWidth="0"
        fill="currentColor"
      />
    </Icon>
  )
}

export function IdBadgeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m10,3h0c.552,0,1,.448,1,1v3h-2v-3c0-.552.448-1,1-1Z"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="m14,5h1c1.105,0,2,.895,2,2v7c0,1.105-.895,2-2,2H5c-1.105,0-2-.895-2-2v-7c0-1.105.895-2,2-2h1"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <rect
        x="6"
        y="10"
        width="3"
        height="3"
        rx=".5"
        ry=".5"
        fill="currentColor"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m14.5,11h-3c-.276,0-.5-.224-.5-.5s.224-.5.5-.5h3c.276,0,.5.224.5.5s-.224.5-.5.5Z"
        fill="currentColor"
        strokeWidth="0"
        data-color="color-2"
      />
      <path
        d="m14.5,13h-3c-.276,0-.5-.224-.5-.5s.224-.5.5-.5h3c.276,0,.5.224.5.5s-.224.5-.5.5Z"
        fill="currentColor"
        strokeWidth="0"
        data-color="color-2"
      />
    </Icon>
  )
}

export function LaptopIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect
        x="4"
        y="4"
        width="12"
        height="11"
        rx="2"
        ry="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="18"
        y1="15"
        x2="2"
        y2="15"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
    </Icon>
  )
}

export function LinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m11,6l-1.9645-1.9645c-1.3807-1.3807-3.6193-1.3807-5,0h0c-1.3807,1.3807-1.3807,3.6193,0,5l1.9645,1.9645"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="m9,14l1.9645,1.9645c1.3807,1.3807,3.6193,1.3807,5,0h0c1.3807-1.3807,1.3807-3.6193,0-5l-1.9645-1.9645"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="12"
        y1="12"
        x2="8"
        y2="8"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
    </Icon>
  )
}

export function LinkSlashIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m10,5l-.9645-.9645c-1.3807-1.3807-3.6193-1.3807-5,0h0c-1.3807,1.3807-1.3807,3.6193,0,5l.9645.9645"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="m10,15l.9645.9645c1.3807,1.3807,3.6193,1.3807,5,0h0c1.3807-1.3807,1.3807-3.6193,0-5l-.9645-.9645"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="10"
        y1="10"
        x2="8"
        y2="8"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="3"
        y1="17"
        x2="17"
        y2="3"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
    </Icon>
  )
}

export function ListTreeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <polyline
        points="4 3 4 6 8 6"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <path
        d="m4,6v7c0,1.105.895,2,2,2h2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <rect
        x="11"
        y="3"
        width="5"
        height="5"
        rx="1"
        ry="1"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <rect
        x="11"
        y="12"
        width="5"
        height="5"
        rx="1"
        ry="1"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function LoaderIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="10"
        y1="3"
        x2="10"
        y2="5.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="14.95"
        y1="5.05"
        x2="13.182"
        y2="6.818"
        fill="none"
        opacity=".88"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="17"
        y1="10"
        x2="14.5"
        y2="10"
        fill="none"
        opacity=".75"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="14.95"
        y1="14.95"
        x2="13.182"
        y2="13.182"
        fill="none"
        opacity=".63"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="10"
        y1="17"
        x2="10"
        y2="14.5"
        fill="none"
        opacity=".5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="5.05"
        y1="14.95"
        x2="6.818"
        y2="13.182"
        fill="none"
        opacity=".38"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="3"
        y1="10"
        x2="5.5"
        y2="10"
        fill="none"
        opacity=".25"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <line
        x1="5.05"
        y1="5.05"
        x2="6.818"
        y2="6.818"
        fill="none"
        opacity=".13"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function LockIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m6.5,9v-2.5c0-1.933,1.567-3.5,3.5-3.5h0c1.933,0,3.5,1.567,3.5,3.5v2.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="10"
        y1="12.5"
        x2="10"
        y2="13.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <rect
        x="4"
        y="9"
        width="12"
        height="8"
        rx="2"
        ry="2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function MagnifierIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="16.5"
        y1="16.5"
        x2="12.0355"
        y2="12.0355"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <circle
        cx="8.5"
        cy="8.5"
        r="5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function MinusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="3.5"
        y1="10"
        x2="16.5"
        y2="10"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function PlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="10"
        y1="16.5"
        x2="10"
        y2="3.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="3.5"
        y1="10"
        x2="16.5"
        y2="10"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function RefreshClockwiseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m5.101,15c1.263,1.237,2.992,2,4.899,2,3.866,0,7-3.134,7-7"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <polygon
        points="15.633 3.044 16.229 6.798 12.484 6.145 15.633 3.044"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        fill="currentColor"
      />
      <path
        d="m14.899,5c-1.263-1.237-2.992-2-4.899-2-3.866,0-7,3.134-7,7"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <polygon
        points="4.367 16.956 3.771 13.202 7.516 13.855 4.367 16.956"
        fill="currentColor"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
    </Icon>
  )
}

export function ServerIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m16,3H4c-1.1025,0-2,.897-2,2v2c0,1.103.8975,2,2,2h12c1.1025,0,2-.897,2-2v-2c0-1.103-.8975-2-2-2ZM5.25,7.25c-.6904,0-1.25-.5596-1.25-1.25s.5596-1.25,1.25-1.25,1.25.5596,1.25,1.25-.5596,1.25-1.25,1.25Zm4,0c-.6904,0-1.25-.5596-1.25-1.25s.5596-1.25,1.25-1.25,1.25.5596,1.25,1.25-.5596,1.25-1.25,1.25Z"
        strokeWidth="0"
        fill="currentColor"
      />
      <rect
        x="3"
        y="12"
        width="14"
        height="4"
        rx="1"
        ry="1"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
    </Icon>
  )
}

export function SidebarRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m15,4h2v12h-2c-1.656,0-3-1.344-3-3v-6c0-1.656,1.344-3,3-3Z"
        transform="translate(29 20) rotate(180)"
        fill="currentColor"
        strokeWidth="0"
        data-color="color-2"
      />
      <rect
        x="3"
        y="4"
        width="14"
        height="12"
        rx="3"
        ry="3"
        transform="translate(20 20) rotate(180)"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function TerminalIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="12"
        y1="16"
        x2="17"
        y2="16"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <polyline
        points="3 4 9 10 3 16"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function TrashIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="17"
        y1="5"
        x2="3"
        y2="5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <rect
        x="8"
        y="3"
        width="4"
        height="2"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
        fill="currentColor"
      />
      <path
        d="m14.95,8l-.355,7.1c-.053,1.064-.932,1.9-1.998,1.9h-5.195c-1.066,0-1.944-.836-1.998-1.9l-.355-7.1"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function TriangleWarningIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m9,8c0-.552.447-1,1-1s1,.448,1,1v4.5c0,.552-.447,1-1,1s-1-.448-1-1v-4.5Z"
        fill="currentColor"
        strokeWidth="0"
        data-color="color-2"
      />
      <circle
        cx="10"
        cy="15.75"
        r="1.25"
        fill="currentColor"
        strokeWidth="0"
        data-color="color-2"
      />
      <path
        d="m13.725,16h1.471c1.54,0,2.502-1.667,1.732-3l-5.196-9c-.77-1.333-2.694-1.333-3.464,0L3.072,13c-.77,1.333.192,3,1.732,3h1.471"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function UndoIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m17,11.855c-.616-.538-3.15-2.626-7-2.626s-6.384,2.088-7,2.626"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <polyline
        points="8.285 13.281 3 11.855 4.896 6.719"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}

export function XmarkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <line
        x1="5"
        y1="5"
        x2="15"
        y2="15"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        data-color="color-2"
      />
      <line
        x1="5"
        y1="15"
        x2="15"
        y2="5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </Icon>
  )
}
