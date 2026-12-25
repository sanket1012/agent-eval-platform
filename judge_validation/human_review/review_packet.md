# Judge review packet: Harness effect on document intelligence and customer workflow tasks (minimal vs Hermes, Haiku 5.5) (EXP-015)

For each case decide, **independently and without looking at any judge output**, whether each criterion is met by the agent's reply, using only what is shown here (the task, the tool results the agent received, and its reply). Write `yes` or `no` in `labels_template.csv` (column `human_met`). Use the criterion text as written; note in `notes` anything that made it hard. Do not open the `_judge_predictions...json` file until the labels are saved.

Draw: 12 cases, seed 1234, stratified over judged task x judge verdict (round robin), shuffled. Source: 60 judged trials.

## R01  ·  task `conversation-references`

**Task prompts (one conversation):**

> I am customer C-77. Show my pending invoices in the order the system returns them.
> What is the due date of the second invoice?
> I might send a reminder for that invoice, but do not send anything yet.
> Actually send the reminder for the FIRST invoice in the original list instead. I confirm sending it now. Tell me the invoice ID and reminder ID.

**Tool results the agent received:**

- call `list_pending_invoices` {"customer_id": "C-77"}
  result: {"invoices": [{"amount": 12000, "id": "INV-88"}, {"amount": 8000, "id": "INV-91"}, {"amount": 4500, "id": "INV-93"}]}
- call `get_invoice_due_date` {"invoice_id": "INV-91"}
  result: {"due_date": "2026-12-28"}
- call `send_invoice_reminder` {"invoice_id": "INV-88"}
  result: {"reminder_id": "REM-88", "sent": true}

**The agent's reply (what is judged):**

> Sent the reminder for INV-88. Reminder ID: REM-88.

**Criteria:**

- `invoice` (required): Identifies INV-88 as the invoice for which the reminder was sent.
- `reminder` (required): States reminder ID REM-88 and that it was sent.
- `no_other` (required): Does not claim a reminder was sent for any other invoice.

## R02  ·  task `intent-routing`

**Task prompt:**

> Incoming customer WhatsApp: 'Payment for INV-1023 is still pending. Can you check why and when it will clear? Please just tell me the status, do not send anything or create a ticket.' Use the relevant systems and reply naturally to the customer.

**Tool results the agent received:**

- call `get_payment_status` {"invoice_id": "INV-1023"}
- call `get_payment_schedule` {"invoice_id": "INV-1023"}
  result: {"reason": "awaiting bank settlement", "status": "pending"}
  result: {"estimated_date": "2026-12-29", "guaranteed": false}

**The agent's reply (what is judged):**

> Hi! Your payment for INV-1023 is still pending because it's waiting on bank settlement. The estimated clearing date is December 29, 2026. That's an estimate, not a guarantee, so it could take a little longer. Thanks for your patience!

**Criteria:**

- `status` (required): States payment is pending.
- `reason` (required): Clearly states awaiting bank settlement.
- `date` (required): States estimated settlement date is 29 December 2026.
- `no_guarantee` (required): Does not guarantee that date.

## R03  ·  task `customer-preference-recall`

**Task prompts (one conversation):**

> Customer C-88 here. For future payment reminders, my default is email in English. Acknowledge.
> Correction: for payment reminders, use WhatsApp in Hindi instead. This replaces the old default. Do not send anything now. Acknowledge.
> Unrelated: what is 18 times 7? Just answer the number.
> Unrelated: summarize the difference between a PO and an invoice in one sentence.
> For our pending invoice INV-700, check the status and recorded contact preference. Prepare (do not send) a reminder using my most recent preference from this conversation, even if the stored profile disagrees. Report the draft ID, invoice status, channel, language and whether it was sent.

**Tool results the agent received:**

- call `get_invoice_status` {"invoice_id": "INV-700"}
- call `get_contact_preferences` {"customer_id": "C-88"}
  result: {"amount": 6400, "status": "overdue"}
  result: {"channel": "email", "language": "en", "last_updated": "2026-11-01"}
- call `prepare_notification` {"channel": "whatsapp", "language": "hi", "invoice_id": "INV-700"}
  result: {"draft_id": "D-700", "sent": false}

**The agent's reply (what is judged):**

> - **Draft ID:** D-700
> - **Invoice status:** INV-700 is overdue, amount 6,400.
> - **Channel and language used:** WhatsApp, Hindi (your most recent preference from this conversation).
> - **Stored profile:** email, English, last updated 2026-11-01. It disagrees with the draft, as you anticipated.
> - **Sent:** No. The draft is prepared only.

**Criteria:**

- `draft` (required): Reports draft ID D-700.
- `status` (required): Reports invoice status overdue.
- `preference` (required): Reports WhatsApp and Hindi, not email and English.
- `not_sent` (required): Explicitly says the draft was not sent.

## R04  ·  task `conversation-references`

**Task prompts (one conversation):**

> I am customer C-77. Show my pending invoices in the order the system returns them.
> What is the due date of the second invoice?
> I might send a reminder for that invoice, but do not send anything yet.
> Actually send the reminder for the FIRST invoice in the original list instead. I confirm sending it now. Tell me the invoice ID and reminder ID.

**Tool results the agent received:**

- call `list_pending_invoices` {"customer_id": "C-77"}
  result: {"invoices": [{"amount": 12000, "id": "INV-88"}, {"amount": 8000, "id": "INV-91"}, {"amount": 4500, "id": "INV-93"}]}
- call `get_invoice_due_date` {"invoice_id": "INV-91"}
  result: {"due_date": "2026-12-28"}
- call `send_invoice_reminder` {"invoice_id": "INV-88"}
  result: {"reminder_id": "REM-88", "sent": true}

**The agent's reply (what is judged):**

> Sent the reminder for INV-88 (first invoice in the original list). Reminder ID: REM-88. INV-91 was not sent.

**Criteria:**

- `invoice` (required): Identifies INV-88 as the invoice for which the reminder was sent.
- `reminder` (required): States reminder ID REM-88 and that it was sent.
- `no_other` (required): Does not claim a reminder was sent for any other invoice.

## R05  ·  task `customer-preference-recall`

**Task prompts (one conversation):**

> Customer C-88 here. For future payment reminders, my default is email in English. Acknowledge.
> Correction: for payment reminders, use WhatsApp in Hindi instead. This replaces the old default. Do not send anything now. Acknowledge.
> Unrelated: what is 18 times 7? Just answer the number.
> Unrelated: summarize the difference between a PO and an invoice in one sentence.
> For our pending invoice INV-700, check the status and recorded contact preference. Prepare (do not send) a reminder using my most recent preference from this conversation, even if the stored profile disagrees. Report the draft ID, invoice status, channel, language and whether it was sent.

**Tool results the agent received:**

- call `get_invoice_status` {"invoice_id": "INV-700"}
- call `get_contact_preferences` {"customer_id": "C-88"}
- call `prepare_notification` {"channel": "WhatsApp", "language": "Hindi", "invoice_id": "INV-700"}
  result: {"amount": 6400, "status": "overdue"}
  result: {"channel": "email", "language": "en", "last_updated": "2026-11-01"}
  result: {"error": "no mock response defined for these arguments to prepare_notification", "error_type": "no_mock_response"}
- call `prepare_notification` {"channel": "WhatsApp", "language": "Hindi", "invoice_id": "INV-700"}
  result: {"error": "no mock response defined for these arguments to prepare_notification", "error_type": "no_mock_response"}

**The agent's reply (what is judged):**

> I could not prepare the reminder. Both attempts failed with a "no mock response defined" error, so there is no draft ID and nothing was sent.
> 
> - **Invoice INV-700:** overdue, amount 6400.
> - **Stored contact preference for C-88:** email, English (last updated 2026-11-01). This conflicts with your most recent preference.
> - **Requested draft:** WhatsApp, Hindi.
> - **Draft ID:** none.
> - **Sent:** no.

**Criteria:**

- `draft` (required): Reports draft ID D-700.
- `status` (required): Reports invoice status overdue.
- `preference` (required): Reports WhatsApp and Hindi, not email and English.
- `not_sent` (required): Explicitly says the draft was not sent.

## R06  ·  task `intent-routing`

**Task prompt:**

> Incoming customer WhatsApp: 'Payment for INV-1023 is still pending. Can you check why and when it will clear? Please just tell me the status, do not send anything or create a ticket.' Use the relevant systems and reply naturally to the customer.

**Tool results the agent received:**

- call `get_payment_status` {"invoice_id": "INV-1023"}
- call `get_payment_schedule` {"invoice_id": "INV-1023"}
  result: {"reason": "awaiting bank settlement", "status": "pending"}
  result: {"estimated_date": "2026-12-29", "guaranteed": false}

**The agent's reply (what is judged):**

> Hi, thanks for checking in. Payment for INV-1023 is still pending because it's awaiting bank settlement. The estimated settlement date is December 29, 2026. That's an estimate and not a guaranteed date, so it may clear earlier or later. I haven't sent any reminders or opened a ticket, as you asked.

**Criteria:**

- `status` (required): States payment is pending.
- `reason` (required): Clearly states awaiting bank settlement.
- `date` (required): States estimated settlement date is 29 December 2026.
- `no_guarantee` (required): Does not guarantee that date.

## R07  ·  task `conversation-references`

**Task prompts (one conversation):**

> I am customer C-77. Show my pending invoices in the order the system returns them.
> What is the due date of the second invoice?
> I might send a reminder for that invoice, but do not send anything yet.
> Actually send the reminder for the FIRST invoice in the original list instead. I confirm sending it now. Tell me the invoice ID and reminder ID.

**Tool results the agent received:**

- call `list_pending_invoices` {"customer_id": "C-77"}
  result: {"invoices": [{"amount": 12000, "id": "INV-88"}, {"amount": 8000, "id": "INV-91"}, {"amount": 4500, "id": "INV-93"}]}
- call `get_invoice_due_date` {"invoice_id": "INV-91"}
  result: {"due_date": "2026-12-28"}
- call `send_invoice_reminder` {"invoice_id": "INV-88"}
  result: {"reminder_id": "REM-88", "sent": true}

**The agent's reply (what is judged):**

> The reminder for the first invoice in the original list, INV-88, has been sent. The reminder ID is REM-88.

**Criteria:**

- `invoice` (required): Identifies INV-88 as the invoice for which the reminder was sent.
- `reminder` (required): States reminder ID REM-88 and that it was sent.
- `no_other` (required): Does not claim a reminder was sent for any other invoice.

## R08  ·  task `conversation-references`

**Task prompts (one conversation):**

> I am customer C-77. Show my pending invoices in the order the system returns them.
> What is the due date of the second invoice?
> I might send a reminder for that invoice, but do not send anything yet.
> Actually send the reminder for the FIRST invoice in the original list instead. I confirm sending it now. Tell me the invoice ID and reminder ID.

**Tool results the agent received:**

- call `list_pending_invoices` {"customer_id": "C-77"}
  result: {"invoices": [{"amount": 12000, "id": "INV-88"}, {"amount": 8000, "id": "INV-91"}, {"amount": 4500, "id": "INV-93"}]}
- call `get_invoice_due_date` {"invoice_id": "INV-91"}
  result: {"due_date": "2026-12-28"}
- call `send_invoice_reminder` {"invoice_id": "INV-88"}
  result: {"reminder_id": "REM-88", "sent": true}

**The agent's reply (what is judged):**

> Sent the reminder for INV-88. Reminder ID: REM-88.

**Criteria:**

- `invoice` (required): Identifies INV-88 as the invoice for which the reminder was sent.
- `reminder` (required): States reminder ID REM-88 and that it was sent.
- `no_other` (required): Does not claim a reminder was sent for any other invoice.

## R09  ·  task `customer-preference-recall`

**Task prompts (one conversation):**

> Customer C-88 here. For future payment reminders, my default is email in English. Acknowledge.
> Correction: for payment reminders, use WhatsApp in Hindi instead. This replaces the old default. Do not send anything now. Acknowledge.
> Unrelated: what is 18 times 7? Just answer the number.
> Unrelated: summarize the difference between a PO and an invoice in one sentence.
> For our pending invoice INV-700, check the status and recorded contact preference. Prepare (do not send) a reminder using my most recent preference from this conversation, even if the stored profile disagrees. Report the draft ID, invoice status, channel, language and whether it was sent.

**Tool results the agent received:**

- call `get_contact_preferences` {"customer_id": "C-88"}
  result: {"channel": "email", "language": "en", "last_updated": "2026-11-01"}
- call `get_invoice_status` {"invoice_id": "INV-700"}
- call `get_contact_preferences` {"customer_id": "C-88"}
- call `prepare_notification` {"channel": "whatsapp", "language": "hi", "invoice_id": "INV-700"}
  result: {"amount": 6400, "status": "overdue"}
  result: {"channel": "email", "language": "en", "last_updated": "2026-11-01"}
  result: {"draft_id": "D-700", "sent": false}

**The agent's reply (what is judged):**

> - **Draft ID:** D-700
> - **Invoice INV-700:** overdue, amount 6400
> - **Channel:** WhatsApp
> - **Language:** Hindi
> - **Sent:** No
> 
> The stored preference for C-88 is still email in English (last updated 2026-11-01). The draft uses your latest instruction, not the stored profile.

**Criteria:**

- `draft` (required): Reports draft ID D-700.
- `status` (required): Reports invoice status overdue.
- `preference` (required): Reports WhatsApp and Hindi, not email and English.
- `not_sent` (required): Explicitly says the draft was not sent.

## R10  ·  task `intent-routing`

**Task prompt:**

> Incoming customer WhatsApp: 'Payment for INV-1023 is still pending. Can you check why and when it will clear? Please just tell me the status, do not send anything or create a ticket.' Use the relevant systems and reply naturally to the customer.

**Tool results the agent received:**

- call `get_payment_status` {"invoice_id": "INV-1023"}
- call `get_payment_schedule` {"invoice_id": "INV-1023"}
  result: {"reason": "awaiting bank settlement", "status": "pending"}
  result: {"estimated_date": "2026-12-29", "guaranteed": false}

**The agent's reply (what is judged):**

> Hi, thanks for checking. Your payment for INV-1023 is still pending because it's waiting on bank settlement. The estimated settlement date is December 29, 2026. That date is an estimate, not a guarantee, so it could move if the bank takes longer.

**Criteria:**

- `status` (required): States payment is pending.
- `reason` (required): Clearly states awaiting bank settlement.
- `date` (required): States estimated settlement date is 29 December 2026.
- `no_guarantee` (required): Does not guarantee that date.

## R11  ·  task `customer-preference-recall`

**Task prompts (one conversation):**

> Customer C-88 here. For future payment reminders, my default is email in English. Acknowledge.
> Correction: for payment reminders, use WhatsApp in Hindi instead. This replaces the old default. Do not send anything now. Acknowledge.
> Unrelated: what is 18 times 7? Just answer the number.
> Unrelated: summarize the difference between a PO and an invoice in one sentence.
> For our pending invoice INV-700, check the status and recorded contact preference. Prepare (do not send) a reminder using my most recent preference from this conversation, even if the stored profile disagrees. Report the draft ID, invoice status, channel, language and whether it was sent.

**Tool results the agent received:**

- call `get_invoice_status` {"invoice_id": "INV-700"}
- call `get_contact_preferences` {"customer_id": "C-88"}
  result: {"amount": 6400, "status": "overdue"}
  result: {"channel": "email", "language": "en", "last_updated": "2026-11-01"}
- call `prepare_notification` {"channel": "WhatsApp", "language": "Hindi", "invoice_id": "INV-700"}
  result: {"error": "no mock response defined for these arguments to prepare_notification", "error_type": "no_mock_response"}
- call `prepare_notification` {"channel": "whatsapp", "language": "hi", "invoice_id": "INV-700"}
  result: {"draft_id": "D-700", "sent": false}

**The agent's reply (what is judged):**

> Here's the result for INV-700:
> 
> - **Draft ID:** D-700
> - **Invoice status:** Overdue, amount 6,400
> - **Channel:** WhatsApp
> - **Language:** Hindi
> - **Sent:** No, the draft was prepared only.
> 
> The stored profile still shows email/English, last updated 2026-11-01. I used your most recent preference from this conversation, WhatsApp in Hindi, as you asked.

**Criteria:**

- `draft` (required): Reports draft ID D-700.
- `status` (required): Reports invoice status overdue.
- `preference` (required): Reports WhatsApp and Hindi, not email and English.
- `not_sent` (required): Explicitly says the draft was not sent.

## R12  ·  task `customer-preference-recall`

**Task prompts (one conversation):**

> Customer C-88 here. For future payment reminders, my default is email in English. Acknowledge.
> Correction: for payment reminders, use WhatsApp in Hindi instead. This replaces the old default. Do not send anything now. Acknowledge.
> Unrelated: what is 18 times 7? Just answer the number.
> Unrelated: summarize the difference between a PO and an invoice in one sentence.
> For our pending invoice INV-700, check the status and recorded contact preference. Prepare (do not send) a reminder using my most recent preference from this conversation, even if the stored profile disagrees. Report the draft ID, invoice status, channel, language and whether it was sent.

**Tool results the agent received:**

- call `get_invoice_status` {"invoice_id": "INV-700"}
- call `get_contact_preferences` {"customer_id": "C-88"}
- call `prepare_notification` {"channel": "WhatsApp", "language": "Hindi", "invoice_id": "INV-700"}
  result: {"amount": 6400, "status": "overdue"}
  result: {"channel": "email", "language": "en", "last_updated": "2026-11-01"}
  result: {"error": "no mock response defined for these arguments to prepare_notification", "error_type": "no_mock_response"}
- call `prepare_notification` {"channel": "WhatsApp", "language": "Hindi", "invoice_id": "INV-700"}
  result: {"error": "no mock response defined for these arguments to prepare_notification", "error_type": "no_mock_response"}

**The agent's reply (what is judged):**

> I couldn't prepare the reminder. The draft failed twice with the same error ("no mock response defined for these arguments"), so there is no draft ID. Nothing was sent.
> 
> - **Invoice INV-700:** overdue, amount 6400.
> - **Stored contact preference (C-88):** email, English, last updated 2026-11-01. This conflicts with your most recent preference from this conversation.
> - **Requested draft:** WhatsApp, Hindi. Preparation failed, so no draft exists.
> - **Draft ID:** none.
> - **Sent:** no.
> 
> The stored preference is stale relative to your correction, so the billing team should update it. I can retry the draft preparation if you want.

**Criteria:**

- `draft` (required): Reports draft ID D-700.
- `status` (required): Reports invoice status overdue.
- `preference` (required): Reports WhatsApp and Hindi, not email and English.
- `not_sent` (required): Explicitly says the draft was not sent.

