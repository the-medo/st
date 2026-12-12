import type { ComponentProps } from "react";
import { Link, useLocation } from "react-router";
import { isWorkmode, withWorkmode } from "../lib/workmode";
import type { Service } from "../lib/types";

/** Cards and the media map must use client-side navigation to keep playback alive. */
export function ServiceLink({
  service: { name, url },
  ...props
}: ComponentProps<"a"> & { service: Service }) {
  const workmode = isWorkmode(useLocation().search);
  if (/^https:/i.test(url)) {
    return (
      <a {...props} href={url} target="_blank" rel="noopener noreferrer"
        aria-label={`${name} (opens in a new tab)`} />
    );
  }
  const path = url.startsWith("#") || url.startsWith("/#") ? "/" + url.split("#")[1] : url;
  return <Link {...props} to={withWorkmode(path, workmode)} />;
}
