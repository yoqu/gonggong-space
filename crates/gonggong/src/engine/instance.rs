use super::Inner;
use crate::protocol::ServerToDaemon;
use crate::service::Outbox;
use std::sync::Arc;

pub(super) fn handle(inner: &Arc<Inner>, msg: ServerToDaemon, out: &Outbox) -> Result<(), ServerToDaemon> {
    match msg {
        ServerToDaemon::WorkspaceInstanceCreate(req) => {
            let (inner, out) = (inner.clone(), out.clone());
            tokio::spawn(async move { inner.workspaces.instance_create(req, &out).await });
            Ok(())
        }
        ServerToDaemon::WorkspaceInstanceRetry(req) => {
            let (inner, out) = (inner.clone(), out.clone());
            tokio::spawn(async move { inner.workspaces.instance_retry(req, &out).await });
            Ok(())
        }
        ServerToDaemon::WorkspaceInstanceCancel(req) => {
            let (inner, out) = (inner.clone(), out.clone());
            tokio::spawn(async move { inner.workspaces.instance_cancel(req, &out).await });
            Ok(())
        }
        ServerToDaemon::WorkspaceInstanceList(req) => {
            inner.workspaces.instance_list(req, out);
            Ok(())
        }
        ServerToDaemon::WorkspaceInstanceBindCheck(req) => {
            let (inner, out) = (inner.clone(), out.clone());
            tokio::spawn(async move { inner.workspaces.instance_bind_check(req, &out).await });
            Ok(())
        }
        ServerToDaemon::WorkspaceInstanceBindRelease { lease_id } => {
            inner.workspaces.instance_bind_release(&lease_id);
            Ok(())
        }
        ServerToDaemon::WorkspaceInstanceRemove(req) => {
            let (inner, out) = (inner.clone(), out.clone());
            tokio::spawn(async move { inner.workspaces.instance_remove(req, &out).await });
            Ok(())
        }
        other => Err(other),
    }
}
