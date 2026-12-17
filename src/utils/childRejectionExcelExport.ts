// src/utils/childRejectionExcelExport.ts
//
// Saves / shares the child-part rejection workbook (built in
// childRejectionWorkbook.ts). Same delivery as the other exports
// (qualityExcelExport, modelPartExcelExport): browser download on web,
// share sheet on Android / iOS.

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as MailComposer from 'expo-mail-composer';
import * as Sharing from 'expo-sharing';
import { bytesToBase64, downloadOnWeb, EXCEL_MIME_TYPE } from './excelFile';
import {
  buildChildRejectionReportWorkbook,
  childRejectionReportFileName,
  writeChildRejectionWorkbookWithFrozenPanes,
  type MultiProcessWorkbookInput,
} from './childRejectionWorkbook';

function buildExcelFile(input: MultiProcessWorkbookInput) {
  const wb = buildChildRejectionReportWorkbook(input);
  return {
    fileName: childRejectionReportFileName(input.plant, input.month),
    bytes: writeChildRejectionWorkbookWithFrozenPanes(wb),
  };
}

async function saveExcelFile({ fileName, bytes }: ReturnType<typeof buildExcelFile>): Promise<{ fileName: string; fileUri: string }> {
  const fileUri = `${FileSystem.documentDirectory}${fileName}`;
  await FileSystem.writeAsStringAsync(fileUri, bytesToBase64(bytes), { encoding: FileSystem.EncodingType.Base64 });
  return { fileName, fileUri };
}

export async function exportChildRejectionsToExcel(input: MultiProcessWorkbookInput): Promise<void> {
  const { fileName, bytes } = buildExcelFile(input);
  if (Platform.OS === 'web') {
    downloadOnWeb(bytes, fileName);
    return;
  }
  const { fileUri } = await saveExcelFile({ fileName, bytes });
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  await Sharing.shareAsync(fileUri, {
    mimeType: EXCEL_MIME_TYPE,
    dialogTitle: 'Export child-part rejections',
    UTI: 'com.microsoft.excel.xlsx',
  });
}

export async function emailChildRejectionsExcel(input: MultiProcessWorkbookInput): Promise<void> {
  if (Platform.OS === 'web') {
    const gmailComposeUrl = `https://mail.google.com/mail/?view=cm&fs=1&su=${encodeURIComponent('Child part rejection report')}`;
    window.open(gmailComposeUrl, '_blank', 'noopener,noreferrer');
    return;
  }
  if (!(await MailComposer.isAvailableAsync())) throw new Error('No email app is configured on this device.');
  const { fileUri } = await saveExcelFile(buildExcelFile(input));
  await MailComposer.composeAsync({
    subject: 'Child part rejection report',
    attachments: [fileUri],
  });
}
