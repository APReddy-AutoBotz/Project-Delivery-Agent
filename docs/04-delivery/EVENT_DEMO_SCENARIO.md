# Event Demo Scenario

Use the synthetic Atlas project to show how a late integration milestone leads
to an owner update, a PM decision, and a leadership report with traceable
evidence. This walkthrough supports STORY-038 in [Issue #14](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/issues/14).

## Start Atlas

Complete local setup and build the workspace. No Docker is needed; the demo
command starts the local database itself. Run `pnpm demo:atlas` and open the owner invitation printed in the
terminal. The harness starts the app on port 5174 with a fresh local synthetic
database. Stop it with Ctrl+C after the session. [Local setup](../06-commercial-deployment/LOCAL_DEVELOPMENT.md#atlas-approval-demo)

Atlas has an October 15 baseline and an October 29 forecast in its reviewed
portfolio spreadsheet. Integration testing started late, the saved PM update
is stale, and the synthetic Jira blocker ATLAS-248 is open.

## Walkthrough

1. **Answer the contextual request.** Sign in as the Atlas contributor. Read
   the project's last known position and the information the request asks
   for. Submit “Access is still pending from Infrastructure.” Select
   **Access pending** and **Confirm for PM review**.
2. **Review the delivery concern and approve the comment.** Sign out, return
   to the app home page, and sign in as the project manager. In
   **Action suggestions**, show Atlas's stale update, ranked actions, and
   ATLAS-248 blocker review. Open **Review Atlas comment**. Compare the
   fixture's current and proposed comment. Check the owner-confirmed access
   status, response ID, required approver and the effect of recording a
   comment before choosing **Approve demo comment**.
3. **Record the simulated action and the PM assessment.** Choose
   **Record simulated comment**. Show the receipt and fixture revision.
   Select medium forecast confidence and choose
   **Confirm API access caused the delay**.
4. **Answer the leadership question.** Sign out and return to the home page.
   Sign in as Leadership, open **Atlas · Delivery approval**, and choose
   **Why is Atlas delayed?** Follow the citations for the 14-day schedule
   change, late start, open blocker, owner reply, captured escalation, and
   PM assessment. Show the confirmed cause and confidence alongside the
   forecast risk labeled as agent inference.
5. **Freeze, approve, and distribute the report.** Choose **Save draft
   snapshot** and compare the snapshot ID in the dashboard,
   **Leadership email preview**, and **Download editable PowerPoint**.
   Choose **Request final approval**. Sign back in as the project manager,
   open **Final report approval**, and choose **Approve final report** and
   **Distribute to Atlas Leadership**. Return as Leadership and open
   **Distributed report** to check the receipt and download the approved deck.

For an audit walkthrough, sign in as the scoped PMO Administrator and open
the Atlas project. In **Atlas comment audit**, choose **Search comment audit**
with all filters blank. Copy the Approval ID displayed for the receipt and
search by that ID to find its decision and attempt. An **Unverified outcome**
entry shows the attempt ID and the reason reconciliation could not confirm
the result.

## Rehearsal evidence

Allow five to seven minutes for the walkthrough after startup. The Jira
comment and escalation use local fixtures. Report distribution uses the
in-app inbox and the email view is a preview. The walkthrough covers the
synthetic workflow. Customer release and pilot acceptance have separate
criteria. [Atlas browser evidence](../05-quality/ATLAS_RELEASE_EVIDENCE.md) · [R1 release criteria](RELEASE-1-VERTICAL-SLICE.md)
