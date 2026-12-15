# Employee name follows Aadhaar: design

**Why:** the name typed or uploaded when an employee is added is shown everywhere, even after Aadhaar verification returns their legal name. Each employee should have one correct name on every screen, email and export.

## Behaviour
- When Aadhaar verification succeeds (OTP or DigiLocker), the employee's name becomes the Aadhaar name, exactly as returned (capitals included).
- If the change is drastic, the old name stays. The PM sees both names in the review and cannot approve without confirming. Approving updates the name.
- Wrong person: the PM rejects. Re-initiating onboarding clears the Aadhaar details, so the employee verifies again.
- Every change is recorded in the activity log with the old and new name.
- Rehire: an employee already on their Aadhaar name keeps it, whatever name the PM types.
- Employees who have not verified are unchanged. Names in uploaded attendance sheets are unchanged.
- Employees who verified before this change: a one-time script lists old and new names (dry run), then updates on `--apply`. Drastic changes are listed, and applied only for ids passed with `--confirm`.

## What counts as drastic
Not drastic when any of these hold:
- the names are equal apart from case, spacing, punctuation or word order;
- the given names match (ignoring titles, the Mohd/Mohammed prefix, initials and common surnames; spelling variants such as Sandeep/Sandip count as equal);
- every word of one name appears in the other, and at least one is more than a common surname. An initial matches a word starting with that letter.

Everything else is drastic, including a shared surname with a different given name, and names that cannot be compared because they are in another script.

## Approaches
- **Verified Aadhaar name (chosen):** official, no reading errors.
- **Read the uploaded card photo:** can be misread or edited.
- **Verified name plus a check of every photo:** extra PM work from misread photos.

## Calls made while building
- Whether a name is awaiting confirmation is worked out by comparing the employee's name with the verified Aadhaar name at review time. Nothing extra is stored, so there is no migration.
- If the name update fails during verification, verification still succeeds. PM approval applies it.
- The PM's submission email also shows the two names when confirmation is needed.
