import type { SVGProps } from "react";

/** The Exhibit mark selected for S.T.'s artifact library. */
export function ArtifactIcon({ size = 20, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
      data-artifact-icon="exhibit"
    >
      <path d="m12 2.5 4.5 4.5-4.5 4.5L7.5 7Z" />
      <path d="M6 14h12l2 3H4ZM4 17v4h16v-4M12 11.5V14" />
    </svg>
  );
}
