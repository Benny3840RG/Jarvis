# Close a stale development mission

The HUD's Live Work screen shows one mission at a time. If more than one
Development mission is still open (not COMPLETE, FAILED, ABORTED or
CONTRADICTED), it refuses to guess and lists them instead. Old missions whose
issue has been closed or abandoned stay open until someone closes them.

Only the owner can close a mission. Run this yourself, in your own terminal,
from `typescript/` (it reads `.env.local` for the API address and service
token):

```sh
npm run mission:close -- 530 550 551 552 --reason "Issue closed on GitHub; mission is stale"
```

- Missions are named by issue number (`550` or `#550`) or by full subject ID,
  and must be in the list Live Work shows.
- It prints what will be closed, asks you to type `CLOSE <n>`, then asks for the
  owner approval token at a hidden prompt. The token is never taken from
  arguments, the environment or a pipe.
- Each mission moves to ABORTED through the governed
  `DEV_TRANSITION_ANY_ACTIVE_TO_ABORTED` transition. The reason is stored as
  abort evidence.
- It refuses a mission that is INDETERMINATE or READY_TO_MERGE, because a merge
  may be in flight or unreconciled and an abort could hide it. Reconcile those
  first.

The HTTP route behind it is `POST /api/v1/development/missions/{subjectId}/abort`.
It needs the service token and the approval token, and it is not exposed as an
MCP tool.
