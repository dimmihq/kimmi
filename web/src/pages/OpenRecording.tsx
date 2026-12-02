import { useQuery } from '@tanstack/react-query';
import { PlayCircle } from 'lucide-react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { api } from '../api/http';
import { useProjects } from '../api/queries';
import { EmptyState, LinkButton, Page } from '../ui';

/**
 * /r/:recordingId, the link the SDKs hand out (`getSessionUrl()`): an SDK knows the session's id but
 * not its project, so this finds the project among the ones the member can see and opens the player.
 */
export function OpenRecording() {
  const { recordingId = '' } = useParams();
  const location = useLocation();
  const projects = useProjects();
  const found = useQuery({
    queryKey: ['open-recording', recordingId, projects.data?.map((project) => project.id)],
    enabled: !!projects.data && !!recordingId,
    retry: false,
    queryFn: async () => {
      for (const project of projects.data ?? []) {
        try {
          await api.get(`/projects/${project.id}/recordings/${recordingId}`);
          return project.id;
        } catch {
          // not in this project
        }
      }
      return null;
    },
  });

  if (found.data) return <Navigate to={`/projects/${found.data}/recordings/${recordingId}${location.search}`} replace />;
  if (projects.isPending || found.isPending) return <div className="h-full bg-canvas" />;
  return (
    <Page>
      <div className="rounded-xl border border-line bg-surface">
        <EmptyState
          icon={PlayCircle}
          title="Recording not found"
          description="It may still be on its way, may have been deleted, or belongs to a project you are not a member of."
          action={
            <LinkButton to="/projects" variant="primary">
              Projects
            </LinkButton>
          }
        />
      </div>
    </Page>
  );
}
