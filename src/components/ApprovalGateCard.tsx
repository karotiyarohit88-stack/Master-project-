import React from 'react';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { RiskDetails } from '../types';

interface ApprovalGateCardProps {
  messageId: string;
  riskDetails: RiskDetails;
  isApproved?: boolean;
  isRejected?: boolean;
  verificationAudit?: unknown;
  executionHash?: string;
  onApprove: (messageId: string, riskDetails: RiskDetails) => void;
  onReject: (messageId: string) => void;
  isProcessing?: boolean;
}

/**
 * Chat risk notices are intentionally not an approval control.
 * Durable decisions are made only through the server-backed Pending Approvals panel.
 */
export const ApprovalGateCard: React.FC<ApprovalGateCardProps> = ({ riskDetails }) => (
  <div className="my-2.5 rounded-2xl border border-amber-300 bg-amber-50 p-3 sm:p-4 text-slate-800 w-full max-w-full min-w-0">
    <div className="flex items-start gap-2">
      <AlertTriangle className="w-5 h-5 text-amber-700 flex-shrink-0 mt-0.5" />
      <div className="min-w-0">
        <h4 className="font-bold text-amber-950 text-sm">मानवीय अनुमति आवश्यक है</h4>
        <p className="text-xs text-amber-900 mt-1">
          यह chat notice durable approval record नहीं बनाता। यहाँ से approve, reject या execute नहीं किया जा सकता।
        </p>
      </div>
    </div>
    <div className="mt-3 rounded-xl border border-amber-200 bg-white p-3 space-y-1.5 text-xs">
      <p><strong>प्रस्तावित कार्रवाई:</strong> {riskDetails.actionDescription}</p>
      <p><strong>सुरक्षा नियम:</strong> {riskDetails.mitigation}</p>
      <p><strong>Reversibility:</strong> {riskDetails.reversibility}</p>
    </div>
    <div className="mt-3 flex items-start gap-2 text-xs text-slate-700">
      <ShieldCheck className="w-4 h-4 text-blue-700 flex-shrink-0 mt-0.5" />
      <p>
        वास्तविक request Dashboard के <strong>Pending Approvals</strong> section से बनाएँ। निर्णय केवल authenticated Tenant Owner कर सकता है; Admin/Member केवल request बना सकते हैं। Server 24-hour expiry, payload integrity और replay protection लागू करता है।
      </p>
    </div>
  </div>
);
