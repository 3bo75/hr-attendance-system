import React, { useState } from 'react'; 
import { useNavigate } from 'react-router-dom';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faEnvelope, faLock, faEye, faEyeSlash, faBuilding, faSpinner, faSun, faMoon } from '@fortawesome/free-solid-svg-icons'; 
import { useForm } from 'react-hook-form';
import z from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import axios from 'axios';
// start dark
import { useTheme } from '../../useTheme';
// end dark


import { API_BASE_URL } from '../../config/api';

const Login = () => {
   
  
    const navigate = useNavigate();
    // start dark
    const { theme, toggleTheme } = useTheme();
    // end dark
    const [isLoading, setIsLoading] = useState(false);
    const [apiError, setApiError] = useState(""); 
    const [showPassword, setShowPassword] = useState(false);
    
    const LoginSchema = z.object({
        email: z.string().email("Please Enter The Correct Email"),
        password: z.string().min(8, "Password must be at least 8 characters"),
    });
    
    const { register, handleSubmit, formState: { errors } } = useForm({
        resolver: zodResolver(LoginSchema),
        mode: "onBlur" 
    });

    const onSubmit = async (data) => {
        setIsLoading(true); 
        setApiError(""); 
        
        try {
            
            const response = await axios.post(`${API_BASE_URL}/api/auth/login`, {
                email: data.email.trim().toLowerCase(),
                password: data.password
            });
            
            
            localStorage.setItem('token', response.data.token);
            localStorage.setItem('user', JSON.stringify(response.data.user));
            
            
            const userRole = response.data.user?.role?.toUpperCase();
            
            if (userRole === 'HR') {
                navigate('/HRDashboard'); 
            } else if (userRole === 'EMPLOYEE') {
                navigate('/EmployeeDashboard'); 
            } else {
                setApiError("Unauthorized role");
            }
            
        } catch (error) {
            if (error.response?.status === 401 || error.response?.status === 403) {
                setApiError("Incorrect Email address Or Password");
            } else {
                setApiError(error.response?.data?.message || "Error when trying to connect with server");
            }
        } finally {
            setIsLoading(false); 
        }
    };

  return (
    // start dark
    <div className="flex min-h-screen w-full bg-white dark:bg-[#070B14] font-sans text-slate-900 dark:text-white transition-colors">
      
      <div className="relative flex w-full flex-col justify-center px-8 py-12 lg:w-[45%] lg:px-20 xl:px-28 z-10">
        
        <div className="absolute left-8 top-8 lg:left-20 lg:top-12 right-8 lg:right-12 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20">
              <FontAwesomeIcon icon={faBuilding} className="text-xl" />
            </div>
            <span className="text-xl font-bold tracking-wide text-slate-900 dark:text-gray-100">HR<span className="text-[#4E82F7] font-light">System</span></span>
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#0E1526] text-slate-700 dark:text-gray-300 hover:border-[#4E82F7] hover:text-[#4E82F7] transition-all"
            aria-label="Toggle theme"
          >
            <FontAwesomeIcon icon={theme === 'dark' ? faSun : faMoon} />
          </button>
        </div>
    {/* // end dark */}

        <div className="mb-10 mt-16 ">
          {/* start dark */}
          <h1 className="mb-3 text-4xl font-bold tracking-tight lg:text-5xl text-slate-900 dark:text-gray-100">
          {/* end dark */}
            Welcome <span className="text-[#4E82F7]">Back</span>
          </h1>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} noValidate className="w-full max-w-sm space-y-5">
          
          {apiError && (
              // start dark
              <div className="p-3 text-sm text-red-600 dark:text-red-400 bg-red-500/10 dark:bg-red-900/20 border border-red-500/30 rounded-lg text-center">
              {/* end dark */}
                  {apiError}
              </div>
          )}

          <div>
            {/* start dark */}
            <div className="group relative flex items-center rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#0E1526] px-4 py-3.5 transition-all focus-within:border-[#4E82F7] focus-within:ring-1 focus-within:ring-[#4E82F7]">
              <FontAwesomeIcon icon={faEnvelope} className="text-gray-400 dark:text-gray-500 group-focus-within:text-[#4E82F7]" />
              <input 
                type="email" 
                placeholder="Email" 
                className="ml-3 w-full bg-transparent text-sm text-slate-900 dark:text-white outline-none placeholder:text-gray-400 dark:placeholder:text-gray-600"
                {...register("email")}
                disabled={isLoading} 
              />
            </div>
            {/* end dark */}
            {errors.email && <p className="text-red-500 text-xs mt-1">{errors.email.message}</p>}
          </div>

          <div> 
            {/* start dark */}
            <div className="group relative flex items-center rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#0E1526] px-4 py-3.5 transition-all focus-within:border-[#4E82F7] focus-within:ring-1 focus-within:ring-[#4E82F7]">
              <FontAwesomeIcon icon={faLock} className="text-gray-400 dark:text-gray-500 group-focus-within:text-[#4E82F7]" />
              <input 
                type={showPassword ? "text" : "password"} 
                placeholder="Password" 
                className="ml-3 w-full bg-transparent text-sm text-slate-900 dark:text-white outline-none placeholder:text-gray-400 dark:placeholder:text-gray-600"
                {...register("password")}
                disabled={isLoading} 
              />
              <button 
                type="button" 
                onClick={() => setShowPassword(!showPassword)}
                className="text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
              >
                <FontAwesomeIcon icon={showPassword ? faEyeSlash : faEye} />
              </button>
            </div>
            {/* end dark */}
            {errors.password && <p className="text-red-500 text-xs mt-1">{errors.password.message}</p>}
          </div>

          <button 
            type="submit" 
            disabled={isLoading}
            className={`mt-8 w-full rounded-lg py-3.5 text-sm font-semibold text-white transition-all 
                ${isLoading ? 'bg-[#4E82F7]/70 cursor-not-allowed' : 'bg-[#4E82F7] hover:bg-blue-500 hover:shadow-[0_0_15px_rgba(78,130,247,0.3)] hover:-translate-0.5'}
            `}
          >
            {isLoading ? (
                <span className="flex items-center justify-center gap-2">
                    <FontAwesomeIcon icon={faSpinner} spin /> 
                    Authenticating...
                </span>
            ) : (
                'Login'
            )}
          </button>
        </form>

      </div>

      {/* start dark */}
      <div className="relative hidden w-[55%] lg:block bg-[#F2F6FF] dark:bg-[#0B1120] overflow-hidden border-l border-gray-200 dark:border-gray-800">
      {/* end dark */}

        {/* start dark */}
        <div 
          className="absolute inset-0 opacity-100 dark:opacity-20 pointer-events-none" 
          style={{ 
            backgroundImage: theme === 'dark'
              ? 'linear-gradient(rgba(255, 255, 255, 0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 255, 255, 0.05) 1px, transparent 1px)'
              : 'linear-gradient(rgba(78, 130, 247, 0.08) 1px, transparent 1px), linear-gradient(90deg, rgba(78, 130, 247, 0.08) 1px, transparent 1px)', 
            backgroundSize: '40px 40px' 
          }}
        ></div>
        {/* end dark */}

        <div className="absolute inset-0 flex flex-col justify-center px-16 lg:px-24 z-10">
          <div className="mb-8 inline-block w-fit rounded-full border border-[#4E82F7]/30 bg-[#4E82F7]/10 px-4 py-1.5">
            <span className="text-xs font-semibold tracking-widest text-[#4E82F7] uppercase">Enterprise Edition</span>
          </div>

          {/* start dark */}
          <h2 className="text-4xl lg:text-5xl font-bold leading-[1.15] text-slate-900 dark:text-white mb-6">
            Intelligent <br/>
            Workforce <br/>
            <span className="text-[#4E82F7]">Management</span>
          </h2>

          <p className="text-gray-600 dark:text-gray-400 text-lg max-w-md leading-relaxed mb-12">
            A centralized, secure platform to streamline human resources, track attendance seamlessly, and empower your organization's growth.
          </p>

          <div className="flex items-center gap-3 mt-8">
            <div className="h-1 w-8 rounded-full bg-[#4E82F7]"></div>
            <div className="h-1 w-2 rounded-full bg-gray-300 dark:bg-gray-700"></div>
            <div className="h-1 w-2 rounded-full bg-gray-300 dark:bg-gray-700"></div>
          </div>
          {/* end dark */}
          
        </div>
      </div>

    </div>
  );
};

export default Login;