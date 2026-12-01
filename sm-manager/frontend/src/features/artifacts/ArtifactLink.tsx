import type { ComponentProps } from "react";
import { Link, useLocation } from "react-router";
import { isWorkmode, withWorkmode } from "../../lib/workmode";

export function ArtifactLink({ query, ...props }: Omit<ComponentProps<typeof Link>, "to"> & { query: Record<string, string> }) {
  const { search } = useLocation();
  return (
    <Link
      {...props}
      to={withWorkmode(`/artifacts?${new URLSearchParams(query)}`, isWorkmode(search))}
    />
  );
}
