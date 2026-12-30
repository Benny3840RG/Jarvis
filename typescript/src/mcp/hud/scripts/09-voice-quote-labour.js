        // Quote labour by voice (#973). The server words the read-back from the
        // quote record; the HUD reads it out word for word and adds only the ask.
        function isQuoteLabourDispatch(dispatch) {
          var proposes = dispatch && dispatch.command && dispatch.command.proposes;
          return !!proposes && proposes.tool === "quotes" && proposes.operation === "setLabour";
        }
        function quoteLabourWhat(capture) {
          var labour = "the labour on quote " + capture.title;
          return { ask: "Change " + labour, staged: "changing " + labour, pending: "change " + labour, effect: "changes" };
        }
        function describeQuoteLabour(dispatch, capture) {
          var readBack = capture.quoteLabour && typeof capture.quoteLabour.readBack === "string" ? capture.quoteLabour.readBack : "";
          if (dispatch.decision === "awaiting-confirmation" && readBack) {
            return { label: readBack + " Say “Nolan confirm” to save it, or “Nolan cancel”.", speech: readBack + " Say my name and yes to save it, or cancel.", tone: "pending" };
          }
          if (dispatch.decision === "saved") {
            var spoken = "Saved on the draft of quote " + capture.title + ". Nothing was sent.";
            var undoHint = typeof dispatch.undoExpiresAt === "number" && dispatch.undoExpiresAt > 0 ? " Say “Nolan undo” to reverse it." : "";
            return { label: spoken + undoHint, speech: spoken, tone: "ok" };
          }
          if (dispatch.decision === "undone") {
            return { label: "Okay, the labour on quote " + capture.title + " is back how it was.", tone: "muted" };
          }
          return null;
        }
