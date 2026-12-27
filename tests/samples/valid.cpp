#include <string>
#include <vector>

class Solution {
public:
    int count(const std::vector<std::string>& words, int n) {
        if (n == 0) return 0;
        return !words[n - 1].empty() + count(words, n - 1);
    }
};

#include <algorithm>
void compact(int values[], int n) {
    std::remove(values, values + n, 0);
}
