package com.company.hr.service;

import com.company.hr.entity.Attendance;
import com.company.hr.entity.User;
import com.company.hr.entity.WifiPresence;
import com.company.hr.enums.AttendanceType;
import com.company.hr.enums.PunchSource;
import com.company.hr.repository.AttendanceRepository;
import com.company.hr.repository.UserRepository;
import com.company.hr.repository.WifiPresenceRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Lateness is judged from the earlier of the punch and the day's first Wi-Fi sighting, so an employee who was
 * already in the building on time is not penalised for a crowded fingerprint reader.
 */
class AttendanceWifiLatenessTest {

    private static final LocalDate DAY = LocalDate.of(2026, 12, 7);

    private AttendanceRepository attendanceRepository;
    private WifiPresenceRepository wifiPresenceRepository;
    private AttendanceService service;
    private User user;

    @BeforeEach
    void setUp() {
        attendanceRepository = Mockito.mock(AttendanceRepository.class);
        UserRepository userRepository = Mockito.mock(UserRepository.class);
        SystemSettingService settingService = Mockito.mock(SystemSettingService.class);
        PayrollService payrollService = Mockito.mock(PayrollService.class);
        wifiPresenceRepository = Mockito.mock(WifiPresenceRepository.class);
        service = new AttendanceService(attendanceRepository, userRepository, settingService,
                payrollService, wifiPresenceRepository);

        // Zero salary: the deduction step is skipped, so only the late flag and minutes are under test.
        user = User.builder().id(1L).machineId("7").fullName("Ali").isActive(true)
                .baseSalary(BigDecimal.ZERO).build();
        when(userRepository.findByMachineId("7")).thenReturn(Optional.of(user));
        when(settingService.getLocalTime(SystemSettingService.WORK_START_TIME)).thenReturn(LocalTime.of(9, 0));
    }

    private void wifiFirstSeen(LocalTime time) {
        LocalDateTime seen = DAY.atTime(time);
        WifiPresence presence = WifiPresence.builder()
                .user(user).presenceDate(DAY).firstSeenAt(seen).lastSeenAt(seen.plusHours(8)).build();
        when(wifiPresenceRepository.findByUserIdAndPresenceDate(1L, DAY)).thenReturn(Optional.of(presence));
    }

    private Attendance punchAt(LocalTime time) {
        service.recordPunch("7", DAY.atTime(time), AttendanceType.CHECK_IN, PunchSource.DEVICE);
        ArgumentCaptor<Attendance> saved = ArgumentCaptor.forClass(Attendance.class);
        verify(attendanceRepository).save(saved.capture());
        return saved.getValue();
    }

    @Test
    void onTimeOnWifiButLatePunchIsNotLate() {
        wifiFirstSeen(LocalTime.of(8, 50));
        Attendance saved = punchAt(LocalTime.of(9, 40));
        assertFalse(Boolean.TRUE.equals(saved.getIsLate()));
        assertEquals(DAY.atTime(9, 40), saved.getTimestamp());
    }

    @Test
    void noWifiSightingJudgesLatenessFromThePunch() {
        Attendance saved = punchAt(LocalTime.of(9, 40));
        assertTrue(Boolean.TRUE.equals(saved.getIsLate()));
        assertEquals(40, saved.getLateMinutes());
    }

    @Test
    void lateWifiSightingIsJudgedFromThatSightingNotThePunch() {
        wifiFirstSeen(LocalTime.of(9, 10));
        Attendance saved = punchAt(LocalTime.of(9, 40));
        assertTrue(Boolean.TRUE.equals(saved.getIsLate()));
        assertEquals(10, saved.getLateMinutes());
    }

    @Test
    void wifiSightingAfterThePunchChangesNothing() {
        wifiFirstSeen(LocalTime.of(10, 0));
        Attendance saved = punchAt(LocalTime.of(9, 40));
        assertTrue(Boolean.TRUE.equals(saved.getIsLate()));
        assertEquals(40, saved.getLateMinutes());
    }
}
