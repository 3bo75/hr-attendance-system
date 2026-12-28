import React, { useEffect, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { 
  faClock, 
  faCalendarDay, 
  faHandHoldingDollar, 
  faFileSignature, 
  faBullhorn,
  faBell,
  faBuilding,
  faRightFromBracket,
  faPlus,
  faDownload,
  faCheckCircle,
  faCircleXmark,
  faSpinner,
  faKey,
  faXmark,
  faQrcode,
  faFingerprint,
  faBars,
  // start dark
  faSun,
  faMoon
  // end dark
} from '@fortawesome/free-solid-svg-icons';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
// start dark
import { useTheme } from '../../useTheme';
// end dark

import { API_BASE_URL } from '../../config/api';

const api = axios.create({
  baseURL: API_BASE_URL,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

const EmployeeDashboard = () => {
    const navigate = useNavigate();
    // start dark
    const { theme, toggleTheme } = useTheme();
    // end dark

    const [activeTab, setActiveTab] = useState('overview');
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [user, setUser] = useState(() => {
        const userData = localStorage.getItem('user');
        return userData ? JSON.parse(userData) : { fullName: 'Employee', role: 'EMPLOYEE' };
    });

    const [leaveBalance, setLeaveBalance] = useState(null);
    const [dailyAttendance, setDailyAttendance] = useState([]);
    const [rawAttendance, setRawAttendance] = useState([]);
    const [myLeaves, setMyLeaves] = useState([]);
    const [myPermissions, setMyPermissions] = useState([]);
    const [salary, setSalary] = useState(null);
    const [transactions, setTransactions] = useState([]);
    const [loading, setLoading] = useState(true);
    const [feedback, setFeedback] = useState({ type: '', message: '' });

    const [selectedMonth] = useState(() => new Date().toISOString().slice(0, 7));
    const [fromDate] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    });
    const [toDate] = useState(() => new Date().toISOString().split('T')[0]);

    const [showLeaveModal, setShowLeaveModal] = useState(false);
    const [showPermissionModal, setShowPermissionModal] = useState(false);
    const [showPasswordModal, setShowPasswordModal] = useState(false);
    const [submitting, setSubmitting] = useState(false);

    const [leaveForm, setLeaveForm] = useState({ startDate: '', endDate: '', reason: '' });
    const [permissionForm, setPermissionForm] = useState({ permissionDate: '', reason: '' });
    const [passwordForm, setPasswordForm] = useState({ currentPassword: '', newPassword: '', confirmNewPassword: '' });

    const showAlert = (type, message) => {
        setFeedback({ type, message });
        setTimeout(() => setFeedback({ type: '', message: '' }), 4000);
    };

    const fetchDashboardData = async () => {
        setLoading(true);
        try {
            const [meRes, balanceRes, dailyRes, rawAttRes, leavesRes, permsRes, salaryRes, txRes] = await Promise.all([
                api.get('/api/users/me'),
                api.get('/api/leaves/balance/me', { params: { month: selectedMonth } }),
                api.get('/api/attendance/me/daily', { params: { from: fromDate, to: toDate } }),
                api.get('/api/attendance/me', { params: { from: fromDate, to: toDate } }),
                api.get('/api/leaves/me'),
                api.get('/api/permissions/me'),
                api.get('/api/payroll/salary/me', { params: { month: selectedMonth } }),
                api.get('/api/payroll/transactions/me', { params: { month: selectedMonth } })
            ]);

            setUser(meRes.data);
            localStorage.setItem('user', JSON.stringify(meRes.data));
            setLeaveBalance(balanceRes.data);
            setDailyAttendance(dailyRes.data || []);
            setRawAttendance(rawAttRes.data || []);
            setMyLeaves(leavesRes.data || []);
            setMyPermissions(permsRes.data || []);
            setSalary(salaryRes.data);
            setTransactions(txRes.data || []);
        } catch (error) {
            if (error.response?.status === 401 || error.response?.status === 403) {
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                navigate('/');
            } else {
                showAlert('error', error.response?.data?.message || 'Failed to load dashboard data');
            }
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        const token = localStorage.getItem('token');
        if (!token) {
            navigate('/');
            return;
        }
        fetchDashboardData();
    }, [selectedMonth]);

    const handleLeaveSubmit = async (e) => {
        e.preventDefault();
        setSubmitting(true);
        try {
            await api.post('/api/leaves', leaveForm);
            showAlert('success', 'Leave request submitted successfully!');
            setShowLeaveModal(false);
            setLeaveForm({ startDate: '', endDate: '', reason: '' });
            fetchDashboardData();
        } catch (error) {
            showAlert('error', error.response?.data?.message || 'Failed to submit leave request');
        } finally {
            setSubmitting(false);
        }
    };

    const handlePermissionSubmit = async (e) => {
        e.preventDefault();
        setSubmitting(true);
        try {
            await api.post('/api/permissions', permissionForm);
            showAlert('success', 'Excuse request submitted successfully!');
            setShowPermissionModal(false);
            setPermissionForm({ permissionDate: '', reason: '' });
            fetchDashboardData();
        } catch (error) {
            showAlert('error', error.response?.data?.message || 'Failed to submit permission request');
        } finally {
            setSubmitting(false);
        }
    };

    const handlePasswordChange = async (e) => {
        e.preventDefault();
        if (passwordForm.newPassword !== passwordForm.confirmNewPassword) {
            showAlert('error', 'New passwords do not match');
            return;
        }
        setSubmitting(true);
        try {
            await api.put('/api/users/me/password', passwordForm);
            showAlert('success', 'Password updated successfully!');
            setShowPasswordModal(false);
            setPasswordForm({ currentPassword: '', newPassword: '', confirmNewPassword: '' });
        } catch (error) {
            showAlert('error', error.response?.data?.message || 'Failed to update password');
        } finally {
            setSubmitting(false);
        }
    };

    const handleDownloadPayslip = () => {
        if (!salary) return;
        const printWindow = window.open('', '_blank', 'width=800,height=600');
        printWindow.document.write(`
            <html>
                <head><title>Payslip - ${salary.month}</title></head>
                <body style="font-family: Arial; padding: 40px;">
                    <h2>HR System - Payslip</h2>
                    <p><strong>Employee:</strong> ${salary.fullName}</p>
                    <p><strong>Month:</strong> ${salary.month}</p>
                    <hr/>
                    <p><strong>Base Salary:</strong> $${salary.baseSalary}</p>
                    <p><strong>Total Bonuses:</strong> +$${salary.totalBonuses}</p>
                    <p><strong>Total Deductions:</strong> -$${salary.totalDeductions}</p>
                    <h3>Net Salary: $${salary.netSalary}</h3>
                    <script>window.print();</script>
                </body>
            </html>
        `);
        printWindow.document.close();
    };

    const handleLogout = () => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        navigate('/');
    };

    const handleSelectTab = (tab) => {
        setActiveTab(tab);
        setMobileMenuOpen(false);
    };

    const formatTime = (isoStr) => {
        if (!isoStr) return '--:--';
        return new Date(isoStr).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    };

    const renderAttendanceMethod = (dateStr, firstCheckIn) => {
        if (!firstCheckIn) {
            // start dark
            return <span className="text-gray-400 dark:text-gray-600 text-xs">-</span>;
            // end dark
        }
        const dayLogs = rawAttendance.filter(
            (log) => log.timestamp && log.timestamp.startsWith(dateStr)
        );
        if (dayLogs.length === 0) {
            // start dark
            return (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                    <FontAwesomeIcon icon={faFingerprint} /> Fingerprint
                </span>
            );
            // end dark
        }
        const sources = [...new Set(dayLogs.map((log) => (log.source || '').toUpperCase()))];
        const hasQr = sources.includes('QR');
        const hasDevice = sources.some((s) => s !== 'QR');

        if (hasQr && hasDevice) {
            // start dark
            return (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-purple-500/10 text-purple-700 dark:text-purple-300 border border-purple-500/20">
                    <FontAwesomeIcon icon={faQrcode} /> QR & Fingerprint
                </span>
            );
            // end dark
        }
        if (hasQr) {
            return (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-[#4E82F7]/15 text-[#4E82F7] border border-[#4E82F7]/30">
                    <FontAwesomeIcon icon={faQrcode} /> QR Code
                </span>
            );
        }
        // start dark
        return (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                <FontAwesomeIcon icon={faFingerprint} /> Fingerprint
            </span>
        );
        // end dark
    };

    const totalLateMinutes = dailyAttendance.reduce((sum, item) => sum + (item.lateMinutes || 0), 0);
    const lateDisplay = totalLateMinutes >= 60 ? `${(totalLateMinutes / 60).toFixed(1)} Hours` : `${totalLateMinutes} Mins`;
    const displayName = user.fullName || user.name || 'Employee';

    return (
        // start dark
        <div className="flex h-screen w-full bg-[#F8FAFC] dark:bg-[#070B14] font-sans text-slate-900 dark:text-white overflow-hidden transition-colors">
        {/* end dark */}
            
            {mobileMenuOpen && (
                <div
                    onClick={() => setMobileMenuOpen(false)}
                    className="fixed inset-0 bg-black/60 z-30 lg:hidden"
                />
            )}

            {/* start dark */}
            <aside
                className={`fixed inset-y-0 left-0 z-40 w-64 bg-white dark:bg-[#0E1526] border-r border-gray-200 dark:border-gray-800 flex flex-col justify-between transform transition-transform duration-200 ease-in-out lg:static lg:translate-x-0 shrink-0 ${
                    mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
                }`}
            >
                <div>
                    <div className="h-20 flex items-center justify-between px-6 lg:px-8 border-b border-gray-200 dark:border-gray-800">
                        <div className="flex items-center">
                            <div className="flex h-8 w-8 items-center justify-center rounded bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20 mr-3">
                                <FontAwesomeIcon icon={faBuilding} className="text-sm" />
                            </div>
                            <span className="text-lg font-bold tracking-wide text-slate-900 dark:text-gray-100">HR<span className="text-[#4E82F7] font-light">System</span></span>
                        </div>
                        <button
                            onClick={() => setMobileMenuOpen(false)}
                            className="lg:hidden text-gray-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white p-1"
                        >
                            <FontAwesomeIcon icon={faXmark} />
                        </button>
                    </div>

                    <nav className="p-4 space-y-2 mt-4">
                        <button onClick={() => handleSelectTab('overview')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${activeTab === 'overview' ? 'bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20' : 'text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-transparent'}`}>
                            <FontAwesomeIcon icon={faCalendarDay} />
                            <span className="text-sm font-medium">My Overview</span>
                        </button>
                        <button onClick={() => handleSelectTab('attendance')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${activeTab === 'attendance' ? 'bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20' : 'text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-transparent'}`}>
                            <FontAwesomeIcon icon={faClock} />
                            <span className="text-sm font-medium">Attendance Log</span>
                        </button>
                        <button onClick={() => handleSelectTab('requests')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${activeTab === 'requests' ? 'bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20' : 'text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-transparent'}`}>
                            <FontAwesomeIcon icon={faFileSignature} />
                            <span className="text-sm font-medium">My Requests</span>
                        </button>
                        <button onClick={() => handleSelectTab('salary')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${activeTab === 'salary' ? 'bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20' : 'text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-transparent'}`}>
                            <FontAwesomeIcon icon={faHandHoldingDollar} />
                            <span className="text-sm font-medium">Salary & Bonuses</span>
                        </button>
                    </nav>
                </div>

                <div className="p-4 border-t border-gray-200 dark:border-gray-800 space-y-2">
                    <button onClick={() => { setMobileMenuOpen(false); setShowPasswordModal(true); }} className="flex w-full items-center gap-3 px-4 py-2.5 text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white rounded-lg transition-all text-sm">
                        <FontAwesomeIcon icon={faKey} /> Change Password
                    </button>
                    <button onClick={handleLogout} className="flex w-full items-center gap-3 px-4 py-3 text-red-600 dark:text-red-400 hover:bg-red-500/10 dark:hover:bg-red-400/10 rounded-lg transition-all">
                        <FontAwesomeIcon icon={faRightFromBracket} />
                        <span className="text-sm font-medium">Logout</span>
                    </button>
                </div>
            </aside>
            {/* end dark */}

            <main className="flex-1 min-w-0 flex flex-col h-full relative overflow-y-auto overflow-x-hidden">
                <div className="hidden lg:block absolute top-[-10%] right-[-5%] w-160 h-160 rounded-full bg-[#4E82F7] opacity-[0.02] blur-[100px] pointer-events-none"></div>

                {/* start dark */}
                <header className="h-20 flex items-center justify-between lg:justify-end gap-3 px-4 sm:px-6 lg:px-10 border-b border-gray-200 dark:border-gray-800 bg-white/85 dark:bg-[#070B14]/80 backdrop-blur-md sticky top-0 z-10 shrink-0">
                    <button
                        onClick={() => setMobileMenuOpen(true)}
                        className="lg:hidden p-2 rounded-lg bg-gray-100 dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 text-gray-700 dark:text-gray-300 hover:text-slate-900 dark:hover:text-white shrink-0"
                        aria-label="Open menu"
                    >
                        <FontAwesomeIcon icon={faBars} />
                    </button>

                    <div className="flex items-center gap-3 sm:gap-5 shrink-0">
                        <button
                            type="button"
                            onClick={toggleTheme}
                            className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-100 dark:bg-[#0E1526] text-gray-700 dark:text-gray-300 hover:border-[#4E82F7] hover:text-[#4E82F7] transition-all"
                            aria-label="Toggle theme"
                        >
                            <FontAwesomeIcon icon={theme === 'dark' ? faSun : faMoon} />
                        </button>

                        <button className="relative text-gray-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white transition-colors">
                            <FontAwesomeIcon icon={faBell} className="text-lg" />
                            <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-red-500"></span>
                        </button>
                        <div className="flex items-center gap-3 pl-3 sm:pl-6 border-l border-gray-200 dark:border-gray-800">
                            <div className="text-right hidden sm:block">
                                <p className="text-sm font-semibold text-slate-900 dark:text-white">{displayName}</p>
                                <p className="text-xs text-[#4E82F7]">{user.jobTitle || user.role}</p>
                            </div>
                            <div className="h-10 w-10 rounded-full bg-gray-200 dark:bg-gray-700 flex items-center justify-center border-2 border-gray-300 dark:border-gray-600 overflow-hidden shrink-0">
                                <img src={`https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=4E82F7&color=fff`} alt="Employee" />
                            </div>
                        </div>
                    </div>
                </header>
                {/* end dark */}

                <div className="p-4 sm:p-6 lg:p-10 z-10 w-full max-w-full">
                    {/* start dark */}
                    {feedback.message && (
                        <div className={`mb-6 p-4 rounded-lg border text-sm ${feedback.type === 'error' ? 'bg-red-500/10 dark:bg-red-900/20 border-red-500/30 dark:border-red-500/40 text-red-700 dark:text-red-400' : 'bg-emerald-500/10 dark:bg-green-900/20 border-emerald-500/30 dark:border-green-500/40 text-emerald-700 dark:text-green-400'}`}>
                            {feedback.message}
                        </div>
                    )}

                    {/* --- START EDIT --- */}
                    <div className="mb-8">
                        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white mb-2">Welcome, {displayName.split(' ')[0]} 👋</h1>
                        <p className="text-gray-600 dark:text-gray-400 text-sm">Here is your attendance and payroll summary for this month.</p>
                    </div>
                    {/* --- CLOSE EDIT --- */}

                    {loading ? (
                        <div className="p-16 text-center text-gray-500 dark:text-gray-400">
                    {/* end dark */}
                            <FontAwesomeIcon icon={faSpinner} spin className="text-3xl text-[#4E82F7] mb-3" />
                            <p>Loading your data...</p>
                        </div>
                    ) : (
                        <>
                            {activeTab === 'overview' && (
                                <>
                                    {/* start dark */}
                                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-10">
                                        <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-6 relative overflow-hidden">
                                            <div className="flex justify-between items-start mb-4">
                                                <div>
                                                    <p className="text-gray-500 dark:text-gray-400 text-sm font-medium mb-1">Leave Balance</p>
                                                    <h3 className="text-3xl font-bold text-slate-900 dark:text-white">{leaveBalance?.remainingDays ?? user.monthlyLeaveDays ?? 0} <span className="text-sm font-normal text-gray-500">Days</span></h3>
                                                </div>
                                                <div className="h-10 w-10 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                                                    <FontAwesomeIcon icon={faCalendarDay} />
                                                </div>
                                            </div>
                                            <p className="text-xs text-blue-600 dark:text-blue-400">Taken: {leaveBalance?.takenDays ?? 0}</p>
                                        </div>

                                        <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-6 relative overflow-hidden">
                                            <div className="flex justify-between items-start mb-4">
                                                <div>
                                                    <p className="text-gray-500 dark:text-gray-400 text-sm font-medium mb-1">Late / Delay</p>
                                                    <h3 className="text-3xl font-bold text-slate-900 dark:text-white">{lateDisplay}</h3>
                                                </div>
                                                <div className="h-10 w-10 rounded-lg bg-orange-500/10 text-orange-600 dark:text-orange-400 flex items-center justify-center">
                                                    <FontAwesomeIcon icon={faClock} />
                                                </div>
                                            </div>
                                            <p className="text-xs text-gray-500">This Month</p>
                                        </div>

                                        <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-6 relative overflow-hidden">
                                            <div className="flex justify-between items-start mb-4">
                                                <div>
                                                    <p className="text-gray-500 dark:text-gray-400 text-sm font-medium mb-1">Expected Bonus</p>
                                                    <h3 className="text-3xl font-bold text-emerald-600 dark:text-green-400">+${salary?.totalBonuses ?? 0}</h3>
                                                </div>
                                                <div className="h-10 w-10 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-green-400 flex items-center justify-center">
                                                    <FontAwesomeIcon icon={faHandHoldingDollar} />
                                                </div>
                                            </div>
                                            <p className="text-xs text-gray-500">Deductions: -${salary?.totalDeductions ?? 0}</p>
                                        </div>

                                        <div className="bg-[#F2F6FF] dark:bg-linear-to-br dark:from-[#1A233A] dark:to-[#0E1526] border border-gray-200 dark:border-gray-700 rounded-xl p-6 relative overflow-hidden">
                                            <div className="flex justify-between items-start mb-4">
                                                <div>
                                                    <p className="text-gray-600 dark:text-gray-300 text-sm font-medium mb-1">Net Salary</p>
                                                    <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-2">${salary?.netSalary ?? user.baseSalary ?? 0}</h3>
                                                </div>
                                                <div className="h-10 w-10 rounded-lg bg-purple-500/15 dark:bg-purple-500/20 text-purple-700 dark:text-purple-300 flex items-center justify-center">
                                                    <FontAwesomeIcon icon={faBullhorn} />
                                                </div>
                                            </div>
                                            <p className="text-xs text-purple-700 dark:text-purple-300 font-medium">Base: ${salary?.baseSalary ?? user.baseSalary ?? 0}</p>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                                        <div className="lg:col-span-2 bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6">
                                            <div className="flex justify-between items-center mb-6">
                                                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Recent Attendance</h3>
                                                <button onClick={() => setActiveTab('attendance')} className="text-sm text-[#4E82F7] hover:underline">View All</button>
                                            </div>
                                            
                                            <div className="overflow-x-auto">
                                                <table className="w-full text-left text-sm text-gray-600 dark:text-gray-400 whitespace-nowrap">
                                                    <thead className="text-xs text-gray-500 uppercase bg-gray-50 dark:bg-[#070B14]/50 border-b border-gray-200 dark:border-gray-800">
                                                        <tr>
                                                            <th className="px-4 py-3 font-medium">Date</th>
                                                            <th className="px-4 py-3 font-medium">Punch In</th>
                                                            <th className="px-4 py-3 font-medium">Punch Out</th>
                                                            <th className="px-4 py-3 font-medium">Method</th>
                                                            <th className="px-4 py-3 font-medium">Status</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {dailyAttendance.length === 0 ? (
                                                            <tr><td colSpan="5" className="px-4 py-6 text-center text-gray-500">No records found.</td></tr>
                                                        ) : (
                                                            dailyAttendance.slice(0, 5).map((row, idx) => (
                                                                <tr key={idx} className="border-b border-gray-200 dark:border-gray-800">
                                                                    <td className="px-4 py-4 text-slate-900 dark:text-gray-200">{row.date}</td>
                                                                    <td className="px-4 py-4">{formatTime(row.firstCheckIn)}</td>
                                                                    <td className="px-4 py-4">{formatTime(row.lastCheckOut)}</td>
                                                                    <td className="px-4 py-4">{renderAttendanceMethod(row.date, row.firstCheckIn)}</td>
                                                                    <td className="px-4 py-4">
                                                                        {!row.firstCheckIn ? (
                                                                            <span className="text-red-600 dark:text-red-400"><FontAwesomeIcon icon={faCircleXmark} /> Absent</span>
                                                                        ) : row.isLate ? (
                                                                            <span className="text-orange-600 dark:text-orange-400">{row.lateMinutes}m Late</span>
                                                                        ) : (
                                                                            <span className="text-emerald-600 dark:text-green-400"><FontAwesomeIcon icon={faCheckCircle} /> On Time</span>
                                                                        )}
                                                                    </td>
                                                                </tr>
                                                            ))
                                                        )}
                                                    </tbody>
                                                </table>
                                            </div>
                                        </div>

                                        <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6 flex flex-col">
                                            <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-6">Latest Payslip</h3>
                                            <div className="flex-1 flex flex-col justify-center items-center text-center p-6 border border-dashed border-gray-300 dark:border-gray-700 rounded-lg bg-gray-50 dark:bg-[#070B14]/50">
                                                <div className="h-16 w-16 rounded-full bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400 flex items-center justify-center text-2xl mb-4">
                                                    <FontAwesomeIcon icon={faHandHoldingDollar} />
                                                </div>
                                                <h4 className="text-slate-900 dark:text-white font-medium mb-1">{salary?.month || selectedMonth}</h4>
                                                <p className="text-2xl font-bold text-[#4E82F7] mb-4">${salary?.netSalary ?? 0}</p>
                                                <button onClick={handleDownloadPayslip} className="w-full py-2.5 bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/30 rounded-lg hover:bg-[#4E82F7] hover:text-white transition-all text-sm font-medium flex items-center justify-center gap-2">
                                                    <FontAwesomeIcon icon={faDownload} /> Download PDF
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                    {/* end dark */}
                                </>
                            )}

                            {activeTab === 'attendance' && (
                                // start dark
                                <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6 overflow-x-auto">
                                    <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-4">Attendance Log History</h3>
                                    <table className="w-full text-left text-sm text-gray-600 dark:text-gray-400 whitespace-nowrap">
                                        <thead className="bg-gray-50 dark:bg-[#070B14] text-xs text-gray-500 uppercase border-b border-gray-200 dark:border-gray-800">
                                            <tr>
                                                <th className="p-3">Date</th>
                                                <th className="p-3">Check-In</th>
                                                <th className="p-3">Check-Out</th>
                                                <th className="p-3">Method</th>
                                                <th className="p-3">Status</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {dailyAttendance.map((row, idx) => (
                                                <tr key={idx} className="border-b border-gray-200 dark:border-gray-800">
                                                    <td className="p-3 text-slate-900 dark:text-white">{row.date}</td>
                                                    <td className="p-3">{formatTime(row.firstCheckIn)}</td>
                                                    <td className="p-3">{formatTime(row.lastCheckOut)}</td>
                                                    <td className="p-3">{renderAttendanceMethod(row.date, row.firstCheckIn)}</td>
                                                    <td className="p-3">{row.isLate ? <span className="text-orange-600 dark:text-orange-400">Late</span> : <span className="text-emerald-600 dark:text-green-400">On Time</span>}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                // end dark
                            )}

                            {/* --- START EDIT --- */}
                            {activeTab === 'requests' && (
                                <div className="space-y-6">
                                    {/* start dark */}
                                    <div className="flex flex-wrap justify-end gap-3">
                                        <button onClick={() => setShowPermissionModal(true)} className="px-4 py-2 bg-white dark:bg-[#0E1526] border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:text-slate-900 dark:hover:text-white transition-all text-sm font-medium flex items-center gap-2">
                                            <FontAwesomeIcon icon={faPlus} /> Excuse / Delay
                                        </button>
                                        <button onClick={() => setShowLeaveModal(true)} className="px-4 py-2 bg-[#4E82F7] text-white rounded-lg hover:bg-blue-500 transition-all text-sm font-medium flex items-center gap-2">
                                            <FontAwesomeIcon icon={faPlus} /> Request Leave
                                        </button>
                                    </div>

                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                        <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6">
                                            <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-4">My Leave Requests</h3>
                                            <div className="space-y-3">
                                                {myLeaves.map(l => (
                                                    <div key={l.id} className="p-3 bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg flex justify-between items-start gap-2">
                                                        <div><p className="text-sm font-medium text-slate-900 dark:text-white">{l.startDate} to {l.endDate}</p><p className="text-xs text-gray-500 dark:text-gray-400">{l.reason}</p></div>
                                                        <span className="text-xs font-semibold shrink-0">{l.status}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                        <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6">
                                            <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-4">My Permissions</h3>
                                            <div className="space-y-3">
                                                {myPermissions.map(p => (
                                                    <div key={p.id} className="p-3 bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg flex justify-between items-start gap-2">
                                                        <div><p className="text-sm font-medium text-slate-900 dark:text-white">{p.permissionDate}</p><p className="text-xs text-gray-500 dark:text-gray-400">{p.reason}</p></div>
                                                        <span className="text-xs font-semibold shrink-0">{p.status}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                    {/* end dark */}
                                </div>
                            )}
                            {/* --- CLOSE EDIT --- */}

                            {activeTab === 'salary' && (
                                // start dark
                                <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6 overflow-x-auto">
                                    <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-4">Salary & Transactions</h3>
                                    <p className="text-gray-600 dark:text-gray-400 text-sm mb-4">Net Salary for {selectedMonth}: <strong className="text-slate-900 dark:text-white">${salary?.netSalary ?? 0}</strong></p>
                                    <table className="w-full text-left text-sm text-gray-600 dark:text-gray-400 whitespace-nowrap">
                                        <thead className="bg-gray-50 dark:bg-[#070B14] text-xs uppercase border-b border-gray-200 dark:border-gray-800">
                                            <tr><th className="p-3">Date</th><th className="p-3">Type</th><th className="p-3">Reason</th><th className="p-3">Amount</th></tr>
                                        </thead>
                                        <tbody>
                                            {transactions.map(tx => (
                                                <tr key={tx.id} className="border-b border-gray-200 dark:border-gray-800">
                                                    <td className="p-3">{tx.transactionDate}</td>
                                                    <td className="p-3">{tx.type}</td>
                                                    <td className="p-3">{tx.reason}</td>
                                                    <td className="p-3 text-emerald-600 dark:text-green-400">${tx.amount}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                // end dark
                            )}
                        </>
                    )}
                </div>
            </main>

            {showLeaveModal && (
                // start dark
                <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 overflow-y-auto">
                    <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl w-full max-w-md p-6 my-auto">
                        <div className="flex justify-between mb-4"><h3 className="font-bold text-slate-900 dark:text-white">Request Leave</h3><button onClick={() => setShowLeaveModal(false)} className="text-gray-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white"><FontAwesomeIcon icon={faXmark} /></button></div>
                        <form onSubmit={handleLeaveSubmit} className="space-y-4 text-sm">
                            <input type="date" required value={leaveForm.startDate} onChange={e => setLeaveForm({ ...leaveForm, startDate: e.target.value })} className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 p-2.5 rounded-lg text-slate-900 dark:text-white" />
                            <input type="date" required value={leaveForm.endDate} onChange={e => setLeaveForm({ ...leaveForm, endDate: e.target.value })} className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 p-2.5 rounded-lg text-slate-900 dark:text-white" />
                            <textarea placeholder="Reason" required value={leaveForm.reason} onChange={e => setLeaveForm({ ...leaveForm, reason: e.target.value })} className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 p-2.5 rounded-lg text-slate-900 dark:text-white" />
                            <button type="submit" disabled={submitting} className="w-full py-2.5 bg-[#4E82F7] text-white rounded-lg font-semibold">Submit</button>
                        </form>
                    </div>
                </div>
                // end dark
            )}

            {showPermissionModal && (
                // start dark
                <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 overflow-y-auto">
                    <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl w-full max-w-md p-6 my-auto">
                        <div className="flex justify-between mb-4"><h3 className="font-bold text-slate-900 dark:text-white">Request Excuse</h3><button onClick={() => setShowPermissionModal(false)} className="text-gray-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white"><FontAwesomeIcon icon={faXmark} /></button></div>
                        <form onSubmit={handlePermissionSubmit} className="space-y-4 text-sm">
                            <input type="date" required value={permissionForm.permissionDate} onChange={e => setPermissionForm({ ...permissionForm, permissionDate: e.target.value })} className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 p-2.5 rounded-lg text-slate-900 dark:text-white" />
                            <textarea placeholder="Reason" required value={permissionForm.reason} onChange={e => setPermissionForm({ ...permissionForm, reason: e.target.value })} className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 p-2.5 rounded-lg text-slate-900 dark:text-white" />
                            <button type="submit" disabled={submitting} className="w-full py-2.5 bg-[#4E82F7] text-white rounded-lg font-semibold">Submit</button>
                        </form>
                    </div>
                </div>
                // end dark
            )}

            {showPasswordModal && (
                // start dark
                <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 overflow-y-auto">
                    <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl w-full max-w-md p-6 my-auto">
                        <div className="flex justify-between mb-4"><h3 className="font-bold text-slate-900 dark:text-white">Change Password</h3><button onClick={() => setShowPasswordModal(false)} className="text-gray-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white"><FontAwesomeIcon icon={faXmark} /></button></div>
                        <form onSubmit={handlePasswordChange} className="space-y-4 text-sm">
                            <input type="password" placeholder="Current Password" required value={passwordForm.currentPassword} onChange={e => setPasswordForm({ ...passwordForm, currentPassword: e.target.value })} className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 p-2.5 rounded-lg text-slate-900 dark:text-white" />
                            <input type="password" placeholder="New Password (min 8 chars)" required minLength={8} value={passwordForm.newPassword} onChange={e => setPasswordForm({ ...passwordForm, newPassword: e.target.value })} className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 p-2.5 rounded-lg text-slate-900 dark:text-white" />
                            <input type="password" placeholder="Confirm Password" required value={passwordForm.confirmNewPassword} onChange={e => setPasswordForm({ ...passwordForm, confirmNewPassword: e.target.value })} className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 p-2.5 rounded-lg text-slate-900 dark:text-white" />
                            <button type="submit" disabled={submitting} className="w-full py-2.5 bg-[#4E82F7] text-white rounded-lg font-semibold">Update</button>
                        </form>
                    </div>
                </div>
                // end dark
            )}

        </div>
    );
};

export default EmployeeDashboard;