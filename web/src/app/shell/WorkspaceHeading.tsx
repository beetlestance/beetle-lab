import { Button } from '../../components/Button.js';

/**
 * The workspace title above its section tabs, part of the persistent workspace frame.
 * `title` makes the name the page's h1; pages with their own h1 get the same look as a
 * paragraph. While the workspace is read the name is a placeholder bar; a failed read
 * says so and offers an explicit retry.
 */
export function WorkspaceHeading({
  name,
  title = true,
  retry,
}: {
  name: string | undefined;
  title?: boolean;
  retry?: (() => void) | undefined;
}) {
  const Title = title ? 'h1' : 'p';
  return (
    <header className="workspace-heading">
      <p className="workspace-heading-eyebrow">Workspaces</p>
      <Title className={`workspace-heading-title${name === undefined && !retry ? ' skeleton-bar' : ''}`}>
        {name ?? (retry ? 'Workspace name unavailable' : <span className="sr-only">Loading workspace name…</span>)}
      </Title>
      {retry && (
        <div role="alert" className="workspace-heading-retry">
          <Button size="sm" onClick={retry}>
            Retry loading
          </Button>
        </div>
      )}
    </header>
  );
}
