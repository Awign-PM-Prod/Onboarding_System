/**
 * Builds backend/src/templates/offer-letter/offer-letter-v1.docx — the seed offer letter template.
 * Text is transcribed word-for-word from source.pdf pages 1–8 (Appendix I / page 9 omitted);
 * concrete values are replaced by {{placeholders}}. Clause 1(iv) drops its Appendix I reference.
 *
 * Usage: node scripts/build-offer-letter-seed-docx.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  ImageRun,
  Packer,
  PageBreak,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType
} from 'docx';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', 'src', 'templates', 'offer-letter');
const OUT = join(dir, 'offer-letter-v1.docx');

const FONT = 'Cambria';
const SIZE = 21; // half-points → 10.5pt
const EMP = '{{salutation}} {{employee_name}}';

const logo = await readFile(join(dir, 'awign-logo.png'));
const hrSignature = await readFile(join(dir, 'hr-signature.png'));

/** "**bold** plain" → TextRuns */
function runs(text, base = {}) {
  return String(text)
    .split(/(\*\*[^*]+\*\*)/g)
    .filter(Boolean)
    .map((part) =>
      part.startsWith('**')
        ? new TextRun({ text: part.slice(2, -2), bold: true, font: FONT, size: SIZE, ...base })
        : new TextRun({ text: part, font: FONT, size: SIZE, ...base })
    );
}

const p = (text, opts = {}) =>
  new Paragraph({ children: runs(text), alignment: AlignmentType.JUSTIFIED, spacing: { after: 120 }, ...opts });
const heading = (text) => new Paragraph({ children: runs(`**${text}**`), spacing: { before: 200, after: 120 } });
/** Numbered sub-item with hanging indent: label "(i)" + text. */
const item = (label, text, { bold = false } = {}) =>
  new Paragraph({
    children: runs(bold ? `**${label} ${text}**` : `${label} ${text}`),
    alignment: AlignmentType.JUSTIFIED,
    indent: { left: 720, hanging: 400 },
    spacing: { after: 120 }
  });
const indented = (text) =>
  new Paragraph({ children: runs(text), alignment: AlignmentType.JUSTIFIED, indent: { left: 320 }, spacing: { after: 120 } });
const blank = () => new Paragraph({ children: [] });

const thin = { style: BorderStyle.SINGLE, size: 6, color: '000000' };
const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const cellBorders = { top: thin, bottom: thin, left: thin, right: thin };
const noBorders = { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };

function detailsTable(rows) {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(
      ([label, value]) =>
        new TableRow({
          children: [
            new TableCell({ borders: cellBorders, width: { size: 46, type: WidthType.PERCENTAGE }, children: [new Paragraph({ children: runs(`**${label}**`) })] }),
            new TableCell({ borders: cellBorders, width: { size: 54, type: WidthType.PERCENTAGE }, children: [new Paragraph({ children: runs(value) })] })
          ]
        })
    )
  });
}

const hrSignatureImage = () =>
  new Paragraph({ children: [new ImageRun({ type: 'png', data: hrSignature, transformation: { width: 113, height: 65 } })] });

function signatureBlock() {
  const left = [hrSignatureImage(), new Paragraph({ children: runs('**Muhammed Rafi A P**') }), new Paragraph({ children: runs('**HR – Head**') })];
  const right = [
    new Paragraph({ children: runs('{{employee_signature}}') }),
    new Paragraph({ children: runs(`**${EMP}**`) }),
    new Paragraph({ children: runs('**Date: {{signed_date}}**') })
  ];
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: noBorders,
    rows: [
      new TableRow({
        children: [
          new TableCell({ borders: noBorders, width: { size: 60, type: WidthType.PERCENTAGE }, verticalAlign: 'bottom', children: left }),
          new TableCell({ borders: noBorders, width: { size: 40, type: WidthType.PERCENTAGE }, verticalAlign: 'bottom', children: right })
        ]
      })
    ]
  });
}

const footerLine = (text) =>
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, font: 'Calibri', size: 15 })] });

const header = new Header({
  children: [new Paragraph({ children: [new ImageRun({ type: 'png', data: logo, transformation: { width: 210, height: 52 } })] })]
});
const footer = new Footer({
  children: [
    footerLine('Registered office: Awign Enterprises Pvt. Ltd. Gopala Krishna Complex, 45/3, Residency Road, MG Road, Bengaluru, Karnataka 560025'),
    footerLine('Corporate office: Awign Enterprises Pvt. Ltd, 3rd & 4th Floor, HustleHub H1904, 19th Main Rd, 1st Sector, HSR Layout, Bengaluru, Karnataka 560102'),
    footerLine('Email: info@awign.com     Website: www.awign.com     CIN:U74999UP2016PTC084683')
  ]
});

// ---------- Page 1 ----------
const page1 = [
  new Paragraph({ alignment: AlignmentType.RIGHT, children: runs('Date: **{{letter_date}}**'), spacing: { after: 240 } }),
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: 240 },
    children: [new TextRun({ text: 'OFFER LETTER', bold: true, underline: { type: UnderlineType.SINGLE }, font: FONT, size: SIZE })]
  }),
  p(`Employee Name: **${EMP}**`),
  p('Congratulations!!'),
  p('Based on your application and interview with us, we are pleased to extend the offer to join Awign Enterprises Private Limited {{client_name}} as **{{designation}}** for a fixed term on a contractual basis.'),
  detailsTable([
    ['Full Name', EMP],
    ['Designation', '{{designation}}'],
    ['City', '{{city}}'],
    ['Type of Employment', 'Contractual'],
    ['Date of Joining', '{{date_of_joining}}'],
    ['Contract Tenure', '{{contract_tenure}}'],
    ['Probation Period', '6 Months'],
    ['Client Name', '{{client_name}}'],
    ['Notice Period During Initial Six (6) Months', '7 Days'],
    ['Notice Period After Completion of six (6) Months', '30 Days'],
    ['Annual Fixed Compensation(Cost to Company)', '{{annual_ctc}}'],
    ['Performance Linked Annual Bonus:', '0/-']
  ]),
  blank(),
  p('In case you do not start your engagement on the date of joining mentioned above without obtaining Company’s prior written approval, it shall be presumed that you are not interested in the employment and the Company shall be entitled to treat this employment as terminated with immediate effect without further notice to you. Your engagement with the Company shall formally commence from your date of joining upon reporting to work.'),
  p('Your gross fixed compensation includes allowances and statutory benefits and will be structured in accordance with the Company’s policy. Your compensation will be subject to statutory deductions and income tax as per the provisions of the Income Tax Act, 1961.'),
  p('Your employment shall be on condition of successful completion of your background verification, including but not limited to employment verification, solicited or unsolicited reference check on you; criminal/civil verification, police verification, educational verification, which the Company may choose to do with or without informing you.'),
  p('The terms of this letter are valid for one (1) day from the date of this letter. If we do not receive confirmation from you before the expiration of this period, this offer will be deemed to have been rejected by you. To indicate your acceptance of this offer, please e-sign on the copy of this letter.'),
  p('Upon your confirmation and acceptance of this Offer Letter, the terms and conditions annexed hereto as Annexure 1 shall be binding upon you.'),
  p('We look forward to hearing from you regarding your decision to join our team. We trust that our relationship will be guided by a quest for excellence in all facets of our interactions as well as based on a foundation of mutual respect and sincerity in all dealings.'),
  new Paragraph({ children: runs('Yours Sincerely,') }),
  new Paragraph({ children: runs('For Awign Enterprises Pvt. Ltd.'), spacing: { after: 120 } }),
  signatureBlock()
];

// ---------- Annexure 1 (pages 2–8) ----------
const annexure = [
  new Paragraph({ children: [new PageBreak()] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: runs('**Annexure 1**'), spacing: { after: 120 } }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: runs('**Terms and Conditions of Contractual Employment.**'), spacing: { after: 200 } }),

  heading('1.Compensation Structure'),
  item('(i)', 'The salary and compensation are subject to be reviewed and modified annually by the Company, but the Company may also seek to review it at other intervals at its discretion. The Company shall also be entitled to withhold any payments towards any amounts loaned to you by the Company or in connection with any other dues payable by you to the Company.'),
  item('(ii)', 'You will be required to work under supervision of Company’s client {{client_name}} and shall be required to work from Client’s location or such other place as assigned by the Client from time to time.'),
  item('(iii)', 'Company, at its sole discretion, reserves the right to increase or decrease the contract period for any reason whatsoever.'),
  item('(iv)', 'Fixed Annual Compensation: {{annual_ctc}}/-', { bold: true }),
  item('(v)', 'Performance Linked Annual Bonus: 0/-', { bold: true }),

  heading('2.Probation and Training Period:'),
  item('(i)', 'You shall be on probation for a period of six months starting from date of joining. On satisfactory completion of your probation period your services in the organization for the contract period will be confirmed by issuance of a confirmation letter. If your performance is found to be unsatisfactory the Company may either extend your probation or terminate your employment with immediate effect at its sole discretion. In this regard the decision of the management of the Company shall be final and binding.'),
  item('(ii)', 'At the time of appointment or joining and thereafter, you will have to execute undertaking(s) and other documents with regard to maintaining the organizational secrecy to protect the interests of the Company.'),

  heading('3.Fulfilment and Obligation:'),
  indented('Any cash bonuses or other expenses paid at the time of joining are recoverable by the Company should you terminate your employment before the completion of your contract period.'),

  heading('4.Target Achievement:'),
  indented('You shall have to meet the target assigned to you by the head of department / seniors / Company or Client from time to time, and performance evaluation will be completely dependent upon whether the target met or exceeded.'),

  heading('5.Working Days and Office Hours:'),
  item('(i)', 'Office working days and time will be as per the norms of the particular Client under which you will be working, which will be subject to change from time to time.'),
  item('(ii)', 'Extra / Weekend Support: If the situation demands, you will have to work extra time or support during weekends/holidays to meet the deadlines. You will be compensated for the same as per the Client policy.'),

  heading('6.Leave, National & Festival Holidays:'),
  indented('Client’s leave and national & festival holiday policy shall apply to your employment and may be modified by the Client at any time, in its sole discretion, upon giving notice to you.'),
  indented('You will be entitled to leave and holiday entitlements as per the Client’s leave and holiday-related policies.'),

  heading('7.Responsibility and Obligations:'),
  item('(i)', 'Consumption of tobacco, pan masala, and alcohol, etc. in the office or during office hours is prohibited; any violation on this account may attract disciplinary action.'),
  item('(ii)', 'You shall not allow access to any outsider or even an ex-employee of the Company during and after the office hours to the office premises or to any information or documents pertaining to the Company or the Client.'),
  item('(iii)', 'You shall not open or create or design any alliance or front or politics among the staff members and shall not participate in any activities related to it, for your oblique motives or for the detriment of the Company, unless permitted by law.'),
  item('(iv)', 'You shall not engage in any malpractice or other forms of misconduct.'),
  item('(v)', 'Facilities extended to you by the Company or Client will not confer a permanent benefit in relation to your employment by virtue of any prevalent practice or local law like Shops and Establishments etc.'),
  item('(vi)', 'By executing the letter, you hereby expressly confirm that you are not in breach and will not be in breach of any of the agreements executed by you prior to executing the letter, including but not limited to the agreements executed with your previous employers.'),

  heading('8.Transferability:'),
  indented('Your place of posting will be at the discretion of the particular Client for which you are working. However, your services are liable to be transferred/seconded/relocated from one location to another, anywhere in India. or overseas for any other Client, from time to time for Client’s needs, whether for a temporary or permanent basis, at the discretion of the Company, in accordance with the requirements and policies of the Company.'),
  indented('You may also be required to make visits and travel for short or long durations, during the course of your employment, both within India and overseas from time to time, as the Client may require in connection with the business of the Client and as necessary for the proper discharge of your duties. You shall be entitled to reimbursement of expenses in line with the Client’s policies from time to time.'),
  indented('Any refusal on your part to a reasonable request from the Company to transfer/second/relocate (temporarily or permanently) or travel in order to meet the Client’s business needs will be treated as an act of misconduct under these terms and conditions. Please note that during the period of travel/transfer/secondment, you may be subject to other laws, rules, and policies as will be informed to you.'),

  heading('9.Code of Conduct and Policies:'),
  indented('The policies and procedures of the Company as well as those of its Clients form an integral part of your employment with the Company and you agree to comply with all such policies and procedures, as modified from time to time. You shall at all times carry out such duties and responsibilities as may be assigned to you by the Company and diligently perform these in compliance with established policies and procedures of the Company endeavouring to the best of your abilities and the interest of the Company. In case of any inconsistency between these terms and conditions and any such policies and procedures, the terms of these terms and conditions will supersede.'),

  heading('10. Intellectual Property:'),
  item('(i)', 'For the purposes to the letter , “Intellectual Property” shall mean trademarks, service marks, trade names, trade dress, logos, copyrights, rights of authorship, inventions, mask work rights, moral rights, patents, rights of inventorship, all applications, registrations and renewals in connection with any of the above, database rights, know-how, trade secrets, formulas, pattern, method, technique, rights of publicity, privacy and/or defamation, designs and all other intellectual and industrial property rights related thereto anywhere in the world, in each case whether or not registered and including pending applications for such rights and the right to file applications for such rights.'),
  item('(ii)', '“IP Materials” means all documents, software, photographic or graphic works of any type, any other materials in any media or format which are created by you in the course of performing your duties, whether individually or jointly with others, under these terms and conditions and which are protected by or relate to Intellectual Property rights. IP Materials shall also include all inventions that (i) are developed by you using equipment, supplies, facilities, trade secrets, Confidential Information (as defined in the NNC Agreement) or proprietary information of the Company, (ii) result from work performed and duties rendered by you for the Company or otherwise during the term of your relationship or engagement with the Company, or (iii) relate to the Company’s business or actual or demonstrably anticipated research and development.'),
  item('(iii)', 'Pursuant to the employment with the Company and the salary agreed to be paid in consideration thereof, you agree and acknowledge, that the Company and/or its Client owns (as exclusive property, free from any obligation towards you) all rights, titles and interests in all the IP Materials developed or conceived by you solely or jointly with others during the period of your employment with the Company, irrespective of whether those are made, conceived or reduced to practice through the use of Company time and facilities.'),
  item('(iv)', 'To the extent the Company and/or its Client is not considered the owner of such IP Materials pursuant to any applicable law, you hereby assign all rights, titles and interest in such IP Materials to the Company from the time of creation of such IP Materials. Such assignment in favour of the Company is worldwide, enterprise wide, perpetual and royalty-free. To the extent that the assignment of the Intellectual Property rights provided in the IP Materials from you to the Company is held unenforceable under applicable law for any reason, you hereby grant to the Company a worldwide, enterprise-wide, perpetual, unlimited right and license in the Intellectual Property rights provided in the IP Materials, to use, modify, improve, interpret, compile, recompile and further sub-license the Intellectual Property rights provided in IP Materials for any purpose of the Company and without identifying or seeking your consent.'),
  item('(v)', 'You agree that all duties and responsibilities rendered by you under the letter are specially ordered or commissioned by the Company for its sole and exclusive use and shall constitute ‘work for hire’ at the instance of the Company, in accordance with Section 17(b) of Copyrights Act, 1957, as amended from time to time. You expressly disclaim any interest in any and all intellectual property rights, and will not, during or at any time after the completion, expiry or termination of the letter in any way question or dispute the ownership of the Intellectual Property rights in the IP Materials developed or created by you during the course of performance of your duties under the letter.'),
  item('(vi)', 'The Company grants to you, for the period of your employment, a limited, India-wide license and right to use the Company’s Intellectual Property to the extent required to provide the duties to the Company under the letter. You agree to waive all moral rights to which you may be entitled under the law or any relevant jurisdiction, even after termination of your employment with the Company and undertake to not initiate any legal proceedings to enforce any such moral rights. You will assist the Company and/or its Clients in any manner the Company requires to enable the Client to perfect or register its title in any of the IP Materials. You hereby irrevocably designate and appoint the Company and its Client and their duly authorized officers and agents as your agent and attorney-in-fact, to act for and on your behalf and stead to execute and file any such documents with the same legal force and effect as if originally executed by you, and you declare that this power of attorney shall be deemed to be coupled with an interest and irrevocable, and may be exercised during any subsequent legal incapacity or the Company’s inability to obtain execution of documents from you for any reason whatsoever.'),
  item('(vii)', 'You hereby waive any right to and agree that you will not raise any objection or claims to any governmental authority including but not limited to the Indian Copyright Board with respect to the ownership of the intellectual property rights, under the provisions of the applicable law, including but not limited to Section 19A of India’s Copyright Act, 1957. You further agree that notwithstanding the provisions of Section 19(4) of the Copyright Act, 1957 or any other applicable law, the assignment under these terms and conditions shall not lapse nor the rights transferred therein revert to you, even if the Company does not exercise the rights under these terms and conditions within a period of one (1) year (or any other period under any other law) from the date the assignment becomes effective.'),
  item('(viii)', 'You shall remain the owner of all of the independent, pre-existing Intellectual Property owned or licensed by you independent of the duties or developed by you independently of the letter (“**Pre-existing Employee IP**”). You shall not incorporate any Pre-existing Employee IP in any of the IP Materials without the prior written consent of the Company. In the event, you incorporate any Pre-existing Employee IP in any of the IP Materials, you hereby grant the Company a worldwide, enterprise wide, perpetual, royalty-free license to use, modify, improve, interpret, compile, recompile and further assign any Pre-Existing Employee IP which has been incorporated by you in the IP Materials to the extent required for the Company to exercise its rights in the IP Materials.'),

  heading('11. Indemnity:'),
  indented('You agree to indemnify the Company and its Client (and their respective affiliates, employees, directors, officers) against any direct and actual losses, claims, costs, expenses, fines, penalties, interests, damages incurred by the Company and/or Client, as the case may be, as a result of any act or omission on your part during the performance of the employment, as well as for breach of any representations, covenants or undertakings of you under the letter. You acknowledge and accept that the Company shall not be liable for any action undertaken by you in your personal capacity. You further accept that the Company shall not be liable for any action undertaken by you beyond the scope of the letter and these terms and conditions. Subject to applicable laws, the Company may recover the Losses from you or deduct/adjust the amount against the remuneration payable by the Company to you.'),

  heading('12. Termination of Service & Notice Period:'),
  indented('The Company may, immediately and without notice and salary in lieu of such notice, terminate your employment for “Cause”.'),
  item('(i)', '“Cause” shall mean (a) your willful disobedience of a lawful direction of the Company, which in the opinion of the Company is a material direction; (b) the commission of a crime by you including those involving moral turpitude, theft, fraud or deceit, or being convicted for any offence; (c) intent to harm the Company – an act that has an adverse effect on the Company’s reputation or business prospects; (d) substantial or continued unwillingness or failure to perform duties as reasonably directed by the Company; (e) gross negligence or deliberate misconduct or non-disclosure of any conflict of interest; (f) violation of the Company’s policies as may be in effect from time to time; (g) employee guilty of any harassment (sexual or otherwise). (h) inefficiency, misappropriation, misrepresentation and insubordination, (i) any breach of terms and conditions of the terms under these terms and conditions, (j) if particulars furnished by you in your application / personal data form or during the interview, or later during the tenure of your service in the organization as the case may be, are subsequently found to be incorrect, (k) you remain absent for four days without approval and do not provide an explanation to the satisfaction of the management regarding such absence, it would be deemed that you have voluntarily terminated your employment without giving any notice and will have no claim to reinstatement, and (l) breach under the Anti Bribery & Anti-Corruption policy of the Company or any kind of fraud. Failing to abide by the Company policies is a risk to our business. We have an obligation to take appropriate action and you will be subject to disciplinary action, including and up to termination without notice or pay in lieu of it.'),
  indented('The Company holds the right to suspend you from employment if it has reasonable ground to believe that you have committed any breach of the terms under these terms and conditions or breach of any of the Company’s policies or have caused any sort of loss to the Company, during which time of suspension, you shall not be entitled to remuneration of any nature from the Company.'),
  heading('(i).1. Notice Period:'),
  item('(i)', 'During the initial six (6) months period, either Party may terminate this employment contract by giving **7** days advance written notice without assigning any reasons. However, the Company reserves the right to pay basic wage in lieu of such notice period to you.'),
  item('(ii)', 'After completion of the initial six (6) months of employment, either party may terminate employment by providing thirty (30) days’ advance written notice, or salary (basic wages) in lieu of such notice, without assigning any reason. In either case, the Company reserves the right to waive the notice period (either in whole or part) by making payment in lieu of the notice period. If the waiver of notice period is at your request, the Company can seek payment from you in lieu of the notice period.'),
  item('(iii)', 'During the notice period you shall not be entitled to any paid or unpaid leave. If any leave is taken due to unavoidable circumstances during the notice period, it will result in the extension of the notice period by the number of days leaves are taken.'),
  item('(iv)', 'Prior to your employment cessation with the Company, you will ensure that all your ongoing activities are successfully completed and handed over as per the Company guidelines on the separation process. In-case you leave the Company without serving a complete notice period, then you will be liable to pay all the business operation losses & training costs incurred by the Company in addition to the salary in lieu of notice period (in whole or part). The final decision on the last working day lies with the Company.'),
  item('(v)', 'The termination of this employment for any reason whatsoever shall not release you from any liabilities or obligations set forth under these terms and conditions . Any terms that you have agreed to with the company that, by its very nature, are expected to survive termination shall survive any such termination.'),
  item('(vi)', 'As part of the termination process, you shall undertake to fully cooperate with the Company and its Clients in all matters relating to the winding-up of pending work, projects, smooth transition and handover to other employees of the Company and for completion of any formalities as may be required by the Company at no additional cost(s) to the Company. The Company’s Intellectual Property and any other assets, documents and information (including any Confidential Information, as defined in the NNC Agreement) acquired by you or are in your possession during the course of your employment shall be returned to the Company as and when so required by the Company and in any case promptly upon termination of employment.'),

  heading('13. Completion of Contract Period:'),
  indented('Your employment shall stand automatically terminated on the expiry of your contract period as provided in the letter or on termination of the Company’s contract with the Client, whichever occurs earlier, without any further notice or obligation on the part of the Company.'),

  heading('14. Non-Disparagement:'),
  item('(i)', 'You shall not, during the term of your employment and at any time thereafter, directly or indirectly, (i) engage in any acts or deeds that would be detrimental to the interests of the Company or any of its affiliates, (ii) tarnish the reputation of, or disparage the Company, its affiliates, their business, their respective management, directors, shareholders, representatives, employees, or people, clients, customers, business relations, organizations connected with the Company and/or any of its affiliates; or (iii) otherwise harm the Company\'s and/or any of its affiliates’ goodwill, business interests or reputation in any manner.'),
  item('(ii)', 'Further, you shall not (directly or indirectly) make any statements (written or verbal, electronically or otherwise, including on social media such as X, Glassdoor, Facebook, LinkedIn, YouTube etc., anonymously or otherwise) or cause or encourage others to make any such statements which would defame, discredit, disparage or in any way criticize the Company and Client, its affiliates, their business, their respective management, directors, shareholders, representatives, employees, or people, clients, customers, business relations, organizations connected with the Company, Client and/or any of its affiliates. The terms of this clause shall continue to operate and apply after the cessation of your employment for any reason, without limitation in time. Notwithstanding the above, this obligation will not extend to any statements or disclosures required to be made by you under legal or regulatory requirements, during the course of any investigations, inquiries, proceedings, actions by regulators or governmental/ judicial/ quasi-judicial authorities.'),

  heading('15. Notices:'),
  indented('Any notices, requests, demands or other communication required or permitted to be given under these terms and conditions shall be written in English and shall be delivered by speed post or by email (hr@awign.com) to the designated addresses of the Parties under these terms and conditions . Any notice, request, demand or other communication delivered to the Party to whom it is addressed as provided in this clause shall be deemed to have been given and received, (i) if sent by speed post with acknowledgement due, on the date on which received, as acknowledged by the postal agency; and (ii) if sent by e-mail, the day immediately after the date of transmission of the e-mail.'),

  heading('16. Governing Law/ Dispute Resolution:'),
  indented('The terms set out in these terms and conditions shall be construed with, and be governed by the laws of India. Any dispute or claim arising out of or relating to these terms and conditions shall be referred to and finally resolved by arbitration under the Arbitration and Conciliation Act, 1996 and the rules framed thereunder, which provisions are deemed to be incorporated by reference into these terms and conditions . A sole arbitrator shall be mutually appointed by the Company for all arbitration proceedings; provided however, the arbitrator is not an interested party with the Company or you in any manner (other than payment of the required arbitration fees). All the proceedings of such arbitration shall be in the English language. The seat and venue of the arbitration shall be Bangalore, India, and the arbitration costs and expenses (other than respective legal expenses) shall be borne equally by both Parties. Subject to the arbitration clause herein, the courts in Bangalore shall have exclusive jurisdiction of any disputes or claims relating to you. Nothing contained herein shall be deemed to prevent either you or the Company from seeking and obtaining injunctive and equitable relief from any court of competent jurisdiction.'),

  heading('17. Force Majeure:'),
  indented('AWIGN ENTERPRISES PRIVATE LIMITED shall not be liable for any failure or delay in the performance of these terms and conditions for the period that such failure or delay is beyond its reasonable control and materially affects the performance of any of its obligations under these terms and conditions .'),

  heading('18. Miscellaneous:'),
  item('(i)', 'Personal data: By executing these terms and conditions , and thereafter by other affirmative acts including by recording acceptance through email or other electronic means, you signify your informed, affirmative consent to Company\'s collection, processing storage and sharing (including with entities outside India and with any group companies and/or any third parties for the purpose of compliance, risk management, operational purposes, administration and management of the business of the Company) of your personal information and sensitive personal data or information for the intended purposes of employment. Please note that your involvement in any violation of data protection laws or causing data breach would result in'),
  item('(ii)', 'disciplinary action, which can lead to immediate termination and withholding of your pecuniary benefits. You agree that the personal data and sensitive personal data or information may be shared, without your prior consent, with government agencies mandated under applicable law to obtain information for the purpose of verification of identity, or for prevention, detection, investigation including cyber incidents, prosecution, and punishment of offences. The Company may also disclose your personal data and sensitive personal data or information to any third party pursuant to an order issued under applicable law, when responding to summons or similar legal process, to protect against fraud and to otherwise co-operate with governmental authority including law enforcement or regulatory authorities.'),
  item('(iii)', 'In the event of a change in applicable law regarding data protection in India, including by way of implementation of the Digital Personal Data Protection Act, 2023 or rules thereunder, you expressly consent to the Company’s continued use, storage, collection and disclosure of your personal information. You agree to provide such additional consents and approvals, in such form and manner, as may be requested by the Company. Should you choose to not provide the Company with such additional consents and approvals, the Company may need to alter the terms of employment.'),
  item('(iv)', 'You are required to inform us in writing about any change in your address and contact details or any other personal information, within seven working days. Last available address will be taken as the correct one for all purposes.'),
  item('(v)', 'Condition: Your employment is subject to (i) you being medically fit, (ii) successful background checks including on criminal history, credit, education, social media, employment history and reference and the verification of your personal information, each to the satisfaction of the Company, from time to time and (iii) submission of relevant documents by you as directed by the Company from time to time within the specified timelines.'),
  item('(vi)', 'You hereby solemnly affirm and state that you have never been convicted by any court in India for any offense with the punishment of imprisonment or involving moral turpitude, and that no criminal case is pending against you in any court situated in India.'),
  item('(vii)', 'You shall be governed by the Company and Client’s policies, as applicable or amended from time to time. You should keep yourself abreast of all the applicable Company and Client’s policies & processes. Please signify your acceptance of these terms and conditions of employment by signing these terms and conditions and returning the same to us for Company’s records.'),
  item('(viii)', 'Assignment: You acknowledge and agree that your obligations under these terms and conditions are personal in nature and shall not be assigned or transferred to any third party without the prior written consent of the Company. However, the Company shall have the right to assign or transfer in whole or in part its rights and obligations to any other party, without your written consent.'),
  item('(ix)', 'Injunctive Relief: You hereby acknowledge (1) that the Company will suffer irreparable harm if you breach your obligations under these terms and conditions ; and (2) that monetary damages will be inadequate to compensate the Company for such a breach. Therefore, if you breach any of such provisions, then the Company shall be entitled to injunctive relief, in addition to any other remedies at law or equity, to enforce such provisions.'),
  item('(x)', 'Severable Provisions: The provisions of these terms and conditions are severable, and if any one or more provisions may be determined to be illegal or otherwise unenforceable, in whole or in part, the remaining provisions and any partially unenforceable provisions to the extent enforceable shall nevertheless be binding and enforceable.'),
  item('(xi)', 'Modifications: These terms and conditions may be modified only by a writing executed by both you and the Company.'),
  item('(xii)', 'Waiver: Any waiver of a default under these terms and conditions must be made in writing and shall not be a waiver of any other default concerning the same or any other provision of these terms and conditions . No delay or omission in the exercise of any right or remedy shall impair such right or remedy or be constructed as a waiver. A consent to or approval of any act shall not be deemed to waive or render unnecessary consent to or approval of any other or subsequent act.'),
  item('(xiii)', 'Survival: Termination of these terms and conditions or expiry of the contract period shall not relieve you of the obligations under clauses on confidentiality obligations, intellectual property, non-competition and non-solicitation, indemnity, termination of services and notice period and miscellaneous clause and any other provisions that by their nature are required to survive these terms and conditions read with the NNC Letter, which shall remain in full force and effect.'),

  blank(),
  new Paragraph({ children: runs('For AWIGN ENTERPRISES PRIVATE LIMITED'), spacing: { before: 240, after: 120 } }),
  hrSignatureImage(),
  new Paragraph({ children: runs('Muhammed Rafi A P') }),
  new Paragraph({ children: runs('HR – Head'), spacing: { after: 200 } }),
  new Paragraph({ children: runs('Place: Bangalore'), spacing: { after: 200 } }),
  p('You hereby accept the terms and conditions of the contract employment with free will and of your own volition.'),
  new Paragraph({ children: runs(`Name of Employee: **${EMP}**`), spacing: { before: 120, after: 160 } }),
  new Paragraph({ children: runs('Signature: {{employee_signature}}'), spacing: { after: 160 } }),
  new Paragraph({ children: runs('Date: **{{signed_date}}**') })
];

const doc = new Document({
  creator: 'Awign Enterprises Pvt. Ltd.',
  title: 'Offer Letter',
  styles: { default: { document: { run: { font: FONT, size: SIZE } } } },
  sections: [
    {
      properties: {
        page: {
          size: { width: 11906, height: 16838 }, // A4
          margin: { top: 1700, bottom: 1300, left: 1280, right: 1100, header: 500, footer: 350 }
        }
      },
      headers: { default: header },
      footers: { default: footer },
      children: [...page1, ...annexure]
    }
  ]
});

await writeFile(OUT, Buffer.from(await Packer.toBuffer(doc)));
console.log(`Wrote ${OUT}`);
