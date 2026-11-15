import { useNavigate } from 'react-router-dom';
import ArabicVectorFontStudio from '@/components/ArabicVectorFontStudio';

const ArabicVectorFontStudioPage = () => {
  const navigate = useNavigate();
  return <ArabicVectorFontStudio onExit={() => navigate('/')} />;
};

export default ArabicVectorFontStudioPage;
