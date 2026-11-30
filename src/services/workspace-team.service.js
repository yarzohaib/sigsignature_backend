const workspaceService = require("./workspace.service");
const gmailService = require("./gmail.service");
const workspaceDomainRepository = require("../repositories/workspace-domain.repository");
const teamRepository = require("../repositories/team.repository");
const { AppError, BadRequestError, ConflictError } = require("../utils/errors");

const MAX_PUSH_CONCURRENCY = 4;

function formatClaim(claim) {
  if (!claim) return null;
  const txt = workspaceService.getTxtRecord(claim.domain, claim.verifyToken);
  const dnsVerified = Boolean(claim.dnsVerifiedAt);
  const delegationVerified = Boolean(claim.delegationCheckedAt);
  return {
    domain: claim.domain,
    adminEmail: claim.adminEmail,
    txtHost: txt.host,
    txtValue: txt.value,
    dnsVerified,
    delegationVerified,
    status: !dnsVerified ? "pending_dns" : !delegationVerified ? "pending_delegation" : "active",
    lastPushedAt: claim.lastPushedAt ? new Date(claim.lastPushedAt).toISOString() : null,
  };
}

function ensureConfigured() {
  if (!workspaceService.isConfigured()) {
    throw new AppError("Google Workspace is not configured on this server.", 503, "WORKSPACE_NOT_CONFIGURED");
  }
}

async function runWithLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}

const workspaceTeamService = {
  async getStatus(userId) {
    const team = await teamRepository.findByOwner(userId);
    const claim = await workspaceDomainRepository.findByUser(userId);
    return {
      configured: workspaceService.isConfigured(),
      delegation: workspaceService.getDelegationDetails(),
      hasTeam: Boolean(team),
      claim: formatClaim(claim),
    };
  },

  async claimDomain({ userId, domain, adminEmail }) {
    ensureConfigured();
    const team = await teamRepository.findByOwner(userId);
    if (!team) {
      throw new ConflictError("Create your team first, then connect Google Workspace.", "WORKSPACE_TEAM_REQUIRED");
    }
    const domainValidation = workspaceService.validateDomainInput
      ? workspaceService.validateDomainInput(domain)
      : { valid: Boolean(workspaceService.normalizeDomain(domain)), domain: workspaceService.normalizeDomain(domain) };

    if (!domainValidation.valid) {
      throw new BadRequestError(
        domainValidation.message || "Enter your company domain, for example company.com. Free mail domains cannot be used.",
        domainValidation.code || "WORKSPACE_BAD_DOMAIN"
      );
    }
    const normalized = domainValidation.domain;
    const admin = String(adminEmail || "").trim().toLowerCase();
    if (workspaceService.emailDomain(admin) !== normalized) {
      throw new BadRequestError("Admin email must be an address on the specified company domain.", "WORKSPACE_ADMIN_DOMAIN_MISMATCH");
    }
    const claim = await workspaceDomainRepository.upsertClaim({
      userId,
      domain: normalized,
      adminEmail: admin,
      verifyToken: workspaceService.newVerifyToken(),
    });
    return formatClaim(claim);
  },

  /** Runs whichever checks are still open. Reports progress instead of failing on "not yet". */
  async verify(userId) {
    ensureConfigured();
    let claim = await workspaceDomainRepository.findByUser(userId);
    if (!claim) {
      throw new ConflictError("Add your domain first.", "WORKSPACE_NO_DOMAIN");
    }

    if (!claim.dnsVerifiedAt) {
      const found = await workspaceService.checkDnsTxt(claim.domain, claim.verifyToken);
      if (!found) return formatClaim(claim);
      claim = (await workspaceDomainRepository.markDnsVerified(userId, claim.domain)) || claim;
    }

    const delegationOk = await workspaceService.verifyDelegation(claim.adminEmail);
    claim = (await workspaceDomainRepository.setDelegationChecked(userId, delegationOk)) || claim;
    return formatClaim(claim);
  },

  /**
   * Pushes personalised signatures to team members. Each item carries the member id and the HTML the
   * browser rendered for that member. Only members of the caller's own team whose email is on the
   * verified domain are ever touched.
   */
  async push({ userId, items }) {
    ensureConfigured();
    const claim = await workspaceDomainRepository.findByUser(userId);
    if (!claim || !claim.dnsVerifiedAt) {
      throw new ConflictError("Verify your domain before pushing signatures.", "WORKSPACE_DOMAIN_NOT_VERIFIED");
    }
    const team = await teamRepository.getWithMembersByOwner(userId);
    if (!team) {
      throw new ConflictError("Create your team first.", "WORKSPACE_TEAM_REQUIRED");
    }
    const membersById = new Map((team.members || []).map((m) => [m.id, m]));

    const results = await runWithLimit(items, MAX_PUSH_CONCURRENCY, async (item) => {
      const member = membersById.get(item.memberId);
      if (!member) {
        return { memberId: item.memberId, email: null, ok: false, code: "MEMBER_NOT_FOUND", message: "Member not found in your team." };
      }
      const email = String(member.email || "").trim().toLowerCase();
      if (workspaceService.emailDomain(email) !== claim.domain) {
        return { memberId: member.id, email, ok: false, code: "NOT_ON_DOMAIN", message: `This address is not on ${claim.domain}.` };
      }
      try {
        const html = gmailService.prepareSignatureHtml(item.html);
        await workspaceService.pushForMailbox(email, html);
        return { memberId: member.id, email, ok: true };
      } catch (error) {
        if (error instanceof AppError) {
          return { memberId: member.id, email, ok: false, code: error.code || "FAILED", message: error.message };
        }
        console.error("[workspace push] unexpected error:", error.message);
        return { memberId: member.id, email, ok: false, code: "FAILED", message: "Something went wrong for this mailbox." };
      }
    });

    const succeeded = results.filter((r) => r.ok).length;
    if (succeeded > 0) await workspaceDomainRepository.markPushed(userId);
    // If delegation is missing, the saved check no longer holds
    if (results.some((r) => r.code === "WORKSPACE_DELEGATION_MISSING") && succeeded === 0) {
      await workspaceDomainRepository.setDelegationChecked(userId, false);
    }
    return { results, summary: { total: results.length, succeeded, failed: results.length - succeeded } };
  },

  async remove(userId) {
    const removed = await workspaceDomainRepository.deleteByUser(userId);
    return { removed: removed > 0 };
  },
};

module.exports = workspaceTeamService;
