# What a green check is allowed to say

19 December 2026

The [CI design](../03-designs/verification-core/evidence.md) starts from the two mistakes that make review confusing. We can prove a limit on issued requests and then talk as if we proved how often a bank debited an account. We can also find one failing execution and lose a stronger argument that there is no successful exit.

Both mistakes come from attaching a single status to the program. I would keep the claim and all the results attached to it. A useful result needs its observation point, scope, method, build and remaining premises. The short review should explain the consequence and show the earliest point at which something went wrong.

A second requirement is an independent list of questions. A missing translation, a lost witness or a removed guard can reduce the work the backend sees. A verifier that counts only its own completed queries can report full coverage in all three cases. Compare the required obligations with the actual ones, then check the answers.

A team can decide a finite check is sufficient for a particular release decision. That decision belongs in the policy. Running out of solver time must not make the same decision implicitly.
