package com.company.hr.service;

import com.company.hr.dto.Dtos.DevicePunchBatchResponse;
import com.company.hr.dto.Dtos.DevicePunchEntry;
import com.company.hr.enums.AttendanceType;
import com.company.hr.enums.PunchSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.mockito.Mockito;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

class DeviceSyncServiceTest {

    private AttendanceService attendanceService;
    private SystemSettingService settingService;
    private DeviceSyncService service;

    @BeforeEach
    void setUp() {
        attendanceService = Mockito.mock(AttendanceService.class);
        settingService = Mockito.mock(SystemSettingService.class);
        when(settingService.getCheckInCodes()).thenReturn(Set.of(0));
        service = new DeviceSyncService(attendanceService, settingService);
        ReflectionTestUtils.setField(service, "apiKey", "secret");
    }

    @Test
    void processesOldestFirstAndMapsPunchCodes() {
        when(attendanceService.recordPunch(any(), any(), any(), any()))
                .thenReturn(AttendanceService.PunchOutcome.RECORDED);
        LocalDateTime early = LocalDateTime.of(2026, 12, 6, 8, 55);
        LocalDateTime late = LocalDateTime.of(2026, 12, 6, 9, 40);
        LocalDateTime out = LocalDateTime.of(2026, 12, 6, 17, 0);

        DevicePunchBatchResponse r = service.recordBatch(List.of(
                new DevicePunchEntry("7", out, 1),
                new DevicePunchEntry("7", late, 0),
                new DevicePunchEntry("7", early, null)));

        assertEquals(3, r.recorded());
        InOrder order = Mockito.inOrder(attendanceService);
        order.verify(attendanceService).recordPunch("7", early, AttendanceType.CHECK_IN, PunchSource.DEVICE);
        order.verify(attendanceService).recordPunch("7", late, AttendanceType.CHECK_IN, PunchSource.DEVICE);
        order.verify(attendanceService).recordPunch("7", out, AttendanceType.CHECK_OUT, PunchSource.DEVICE);
    }

    @Test
    void countsDuplicatesAndReportsUnknownIds() {
        LocalDateTime t = LocalDateTime.of(2026, 12, 6, 9, 0);
        when(attendanceService.recordPunch(eq("1"), any(), any(), any()))
                .thenReturn(AttendanceService.PunchOutcome.DUPLICATE);
        when(attendanceService.recordPunch(eq("99"), any(), any(), any()))
                .thenReturn(AttendanceService.PunchOutcome.UNKNOWN_USER);

        DevicePunchBatchResponse r = service.recordBatch(List.of(
                new DevicePunchEntry("1", t, 0), new DevicePunchEntry("99", t, 0), new DevicePunchEntry("99", t.plusHours(8), 1)));

        assertEquals(0, r.recorded());
        assertEquals(1, r.duplicates());
        assertEquals(2, r.rejected());
        assertEquals(List.of("99"), r.unknownMachineIds());
    }

    @Test
    void rejectsWrongOrMissingKey() {
        assertThrows(AccessDeniedException.class, () -> service.verifyKey(null));
        assertThrows(AccessDeniedException.class, () -> service.verifyKey("nope"));
        assertDoesNotThrow(() -> service.verifyKey("secret"));

        ReflectionTestUtils.setField(service, "apiKey", "");
        assertThrows(AccessDeniedException.class, () -> service.verifyKey(""));
    }
}
