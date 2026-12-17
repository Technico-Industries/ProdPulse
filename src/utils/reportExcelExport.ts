// src/utils/reportExcelExport.ts
//
// Saves / shares the Generate Report workbook (built in reportWorkbook.ts).
// Web triggers a normal browser download; Android/iOS write the file into the
// app's sandboxed document directory and open the native share sheet, since
// Expo's managed workflow has no direct "Downloads" folder write access.

import { Platform } from 'react-native';
// Expo SDK 57's expo-file-system default export switched to a new
// File/Directory/Paths API. The documentDirectory + writeAsStringAsync
// functions used below still live at the /legacy subpath.
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { bytesToBase64, downloadOnWeb, EXCEL_MIME_TYPE } from './excelFile';
import { buildReportFile, reportFileName, type ReportWorkbookInput } from './reportWorkbook';

/**
 * Builds the workbook and saves/downloads/shares it depending on platform.
 * Throws on failure — the caller (GenerateReportScreen) owns the loading
 * state and the success/error message.
 */
export async function exportReportToExcel(input: ReportWorkbookInput): Promise<void> {
  const bytes = buildReportFile(input);
  const fileName = reportFileName(input.filters);

  if (Platform.OS === 'web') {
    downloadOnWeb(bytes, fileName);
    return;
  }

  const fileUri = `${FileSystem.documentDirectory}${fileName}`;
  await FileSystem.writeAsStringAsync(fileUri, bytesToBase64(bytes), { encoding: FileSystem.EncodingType.Base64 });

  const canShare = await Sharing.isAvailableAsync();
  if (!canShare) {
    // Rare on real devices, but fail clearly rather than silently leaving
    // the file only in app-private storage with no way for the user to reach it.
    throw new Error('Sharing is not available on this device.');
  }
  await Sharing.shareAsync(fileUri, {
    mimeType: EXCEL_MIME_TYPE,
    dialogTitle: 'Export Production Report',
    UTI: 'com.microsoft.excel.xlsx',
  });
}
